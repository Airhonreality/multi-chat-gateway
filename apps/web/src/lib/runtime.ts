import { loadEnv } from "@agency/core";
import { createLiveContainer, parseMasterKey, type LiveContainer } from "@agency/db";
import { bootMock, type MockContainer } from "@agency/mock";
import { parseRealtimeMode, realtimeFromEnv } from "./realtime/mode";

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
    return { mode: "live", container };
  }
  if (realtimeMode === "ably") throw new Error("[realtime] REALTIME_MODE=ably requiere DATA_MODE=live");
  const container = await bootMock({ env: process.env, scenario: process.env.MOCK_SCENARIO });
  return { mode: "mock", container };
}

/**
 * Comprobación de arranque (instrumentation.ts): en live sin variables de nivel 0 la instancia no
 * arranca, con un mensaje que nombra las variables que faltan. No abre la base.
 */
export function assertRuntimeConfig(env: Record<string, string | undefined>): void {
  loadEnv(env);
}
