import { loadEnv, usdToMicro } from "@agency/core";
import { createLiveContainer, parseMasterKey, type LiveContainer } from "@agency/db";
import { bootMock, MOCK_AI_CONFIG, type MockContainer } from "@agency/mock";
import { parseRealtimeMode, realtimeFromEnv } from "./realtime/mode";
import { hashPassword } from "better-auth/crypto";

/**
 * Punto de entrada de la aplicación para el contenedor. Es el único lugar que lee DATA_MODE,
 * MOCK_SCENARIO y DATABASE_URL del entorno: el resto de paquetes recibe los valores por parámetro.
 *
 * - mock: contenedor en memoria con los fixtures de packages/mock (sin cambios).
 * - live: contenedor sobre Postgres real (`createLiveContainer`, packages/db). `loadEnv` exige las
 *   variables de nivel 0 de live (DATABASE_URL incluida) y falla con la lista de nombres que faltan.
 *
 * Se guarda en globalThis para que el modo de desarrollo de Next no cree un contenedor nuevo (con
 * estado vacío) en cada módulo o ruta. Un arranque fallido no queda cacheado: la siguiente petición
 * vuelve a intentarlo.
 */
export interface MockRuntime {
  mode: "mock";
  container: MockContainer;
}

export interface LiveRuntime {
  mode: "live";
  container: LiveContainer;
}

export type AppRuntime = MockRuntime | LiveRuntime;

/** Contenedor de cualquiera de los dos modos: las rutas y casos de uso solo usan los puertos comunes. */
export type AppContainer = MockContainer | LiveContainer;

const SLOT = Symbol.for("agency.app-runtime");

export function getRuntime(): Promise<AppRuntime> {
  const holder = globalThis as unknown as Record<symbol, Promise<AppRuntime> | undefined>;
  holder[SLOT] ??= buildRuntime().catch((error: unknown) => {
    holder[SLOT] = undefined;
    throw error;
  });
  return holder[SLOT];
}

async function buildRuntime(): Promise<AppRuntime> {
  const env = loadEnv(process.env);
  // REALTIME_MODE se valida siempre: un valor mal escrito falla al arrancar en cualquier modo.
  const realtimeMode = parseRealtimeMode(process.env.REALTIME_MODE);
  if (env.mode === "live") {
    const container = await createLiveContainer({
      databaseUrl: env.data.DATABASE_URL,
      // Secretos de nivel 1 cifrados en la tabla `secrets` (DrizzleSecretsPort, AES-256-GCM con la
      // clave maestra de nivel 0). Una clave mal formada impide arrancar en live.
      masterKey: parseMasterKey(env.data.ENCRYPTION_MASTER_KEY),
      // sse: el contenedor usa su bus en proceso. ably: adaptador de Ably (docs/03-mensajeria.md §6).
      realtime: realtimeFromEnv(realtimeMode, { DATA_MODE: env.data.DATA_MODE, ABLY_API_KEY: env.data.ABLY_API_KEY }),
    });
    // Auto-setup: asegurar la instalación, crear el owner con datos por defecto si está pendiente,
    // completar los datos de la instancia y cerrar la instalación automáticamente.
    // Así el usuario nunca tiene que llenar formularios manualmente.
    try {
      await container.instance.ensureInstallation(1);
      const installation = await container.instance.getInstallation();
      if (installation?.status === "pending") {
        const password = process.env.SETUP_ADMIN_PASSWORD ?? "admin12345678";
        const passwordHash = await hashPassword(password);
        await container.instance.createOwner({
          organizationName: "Agencia (local)",
          timezone: "UTC",
          email: "admin@local",
          name: "Administrador",
          passwordHash,
        });
      }
      // Si el owner ya existe (o acabamos de crearlo), completar los datos de la instancia y cerrar.
      const ctx = await container.instance.ownerContext();
      if (ctx) {
        const org = await container.instance.getOrganization(ctx.organizationId);
        if (org) {
          await container.instance.updateOrganization(
            ctx.organizationId,
            { name: org.name ?? "Agencia (local)", timezone: "UTC" },
            ctx.membershipId,
          );
          await container.instance.setSetting(
            "instance",
            { instanceName: "Agencia local", agencyName: org.name ?? "Agencia (local)", timezone: "UTC", language: "es" },
            ctx.membershipId,
          );
        }
        try {
          await container.instance.completeInstallation(ctx.organizationId, ctx.membershipId);
        } catch {
          // Ya completada: ignorar.
        }
      }
    } catch {
      // Si algo falla en el auto-setup, no rompemos el arranque: el usuario podrá completar /setup manualmente.
    }
    return { mode: "live", container };
  }
  if (realtimeMode === "ably") throw new Error("[realtime] REALTIME_MODE=ably requiere DATA_MODE=live");
  const container = await bootMock({ env: process.env, scenario: process.env.MOCK_SCENARIO });
  return { mode: "mock", container };
}

/**
 * Límite diario de IA por defecto, en micro-USD. Es solo el respaldo: el valor operativo es el que se
 * guarda en /ajustes/ia (`app_settings`, clave `ai`). Sin ajuste guardado, usa AI_BUDGET_USD_DAILY si
 * está definida y, si no, el valor del modo mock (5 USD). Ver docs/06, sección 2.3.
 */
export function aiBudgetFallbackMicroUsd(env: Record<string, string | undefined> = process.env): bigint {
  return usdToMicro(env.AI_BUDGET_USD_DAILY) ?? MOCK_AI_CONFIG.dailyLimitMicroUsd;
}

/**
 * Comprobación de arranque (instrumentation.ts): en live sin variables de nivel 0 la instancia no
 * arranca, con un mensaje que nombra las variables que faltan. No abre la base.
 */
export function assertRuntimeConfig(env: Record<string, string | undefined>): void {
  loadEnv(env);
}

/** Type guard: solo el contenedor live expone `gateways` y `gatewayCommands`. */
export function isLiveContainer(rt: AppContainer): rt is LiveRuntime["container"] {
  return "gateways" in rt && "gatewayCommands" in rt;
}
