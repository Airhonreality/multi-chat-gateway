import { loadEnv, usdToMicro } from "@agency/core";
import { createLiveContainer, parseMasterKey, resolveDbDriver, type LiveContainer } from "@agency/db";
import { InProcessJobPort } from "@agency/mock";
import { JobPortConKick } from "@/lib/inngest/job-port";
import { bootMock, MOCK_AI_CONFIG, type MockContainer } from "@agency/mock";
import { parseRealtimeMode, realtimeFromEnv } from "./realtime/mode";
import { createMediaStorage } from "@agency/media-storage";
import { startVoiceNoteWorkerFromEnv } from "@/lib/transcription/voice-note-worker";
import { attachHistoryPorts, ensureLocalMediaSecret, historyWiringIdOf } from "./history/attach";
import { createHistoryPorts, HISTORY_WIRING_ID } from "./history/wiring";
import { resolveLivePgliteDir } from "./live-pglite-path";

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

export async function getRuntime(): Promise<AppRuntime> {
  const holder = globalThis as unknown as Record<symbol, Promise<AppRuntime> | undefined>;
  holder[SLOT] ??= buildRuntime().catch((error: unknown) => {
    holder[SLOT] = undefined;
    throw error;
  });
  const runtime = await holder[SLOT];
  if (runtime.mode === "live") alinearHistorial(runtime.container);
  return runtime;
}

/**
 * El contenedor vive en globalThis: un proceso que arrancó con un cableado anterior conserva su `history`
 * aunque el código haya cambiado (los métodos nuevos no existen y las rutas responden 503). Si la huella del
 * cableado no coincide con la vigente, se recablean solo los puertos de historial; la base no se vuelve a abrir.
 */
function alinearHistorial(container: LiveRuntime["container"]): void {
  if (historyWiringIdOf(container) === HISTORY_WIRING_ID) return;
  const storage = createMediaStorage(process.env);
  attachHistoryPorts(container, createHistoryPorts({ container, storage }), HISTORY_WIRING_ID);
}

async function buildRuntime(): Promise<AppRuntime> {
  const env = loadEnv(process.env);
  // REALTIME_MODE se valida siempre: un valor mal escrito falla al arrancar en cualquier modo.
  const realtimeMode = parseRealtimeMode(process.env.REALTIME_MODE);
  if (env.mode === "live") {
    // Driver según DB_DRIVER (packages/db, resolveDbDriver), obligatorio en live: la presencia de DATABASE_URL
    // ya no lo decide. Con pglite la base vive en PGLITE_DATA_DIR y DATABASE_URL no se abre.
    const database =
      resolveDbDriver(process.env) === "postgres"
        ? { databaseUrl: env.data.DATABASE_URL }
        : { pglite: resolveLivePgliteDir(process.env) };
    const container = await createLiveContainer({
      ...database,
      // Secretos de nivel 1 cifrados en la tabla `secrets` (DrizzleSecretsPort, AES-256-GCM con la
      // clave maestra de nivel 0). Una clave mal formada impide arrancar en live.
      masterKey: parseMasterKey(env.data.ENCRYPTION_MASTER_KEY),
      // sse: el contenedor usa su bus en proceso. ably: adaptador de Ably (docs/03-mensajeria.md §6).
      realtime: realtimeFromEnv(realtimeMode, { DATA_MODE: env.data.DATA_MODE, ABLY_API_KEY: env.data.ABLY_API_KEY }),
      // Modo real: ningún simulador responde (canal sin adaptador, IA simulada, documentos, fuente de datos).
      realMode: true,
      // Reintentos del outbox (B5): outbox.kick a Inngest a la hora del reintento; el resto, como antes.
      jobs: new JobPortConKick(new InProcessJobPort()),
    });
    // Historial: puertos conectados a la base y al almacenamiento de medios (MEDIA_STORAGE, por defecto fs).
    ensureLocalMediaSecret();
    const mediaStorage = createMediaStorage(process.env);
    attachHistoryPorts(container, createHistoryPorts({ container, storage: mediaStorage }), HISTORY_WIRING_ID);
    // Transcripción de notas de voz (historial y tiempo real). Desactivada salvo VOICE_TRANSCRIPTION=whisperx.
    startVoiceNoteWorkerFromEnv(container, mediaStorage, process.env);
    // La instalación pendiente NO crea ningún propietario aquí. El propietario lo crea solo el flujo
    // de instalación: /setup (apps/web/src/app/setup) o el lanzador (scripts/launcher + launcher-bootstrap.ts),
    // que pide correo y contraseña al operador. Sin credenciales por defecto en el código.
    await container.instance.ensureInstallation(1);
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
 * arranca, con un mensaje que nombra las variables que faltan. En live también exige un DB_DRIVER
 * válido, para que la falta de driver se vea al arrancar y no en la primera petición. No abre la base.
 */
export function assertRuntimeConfig(env: Record<string, string | undefined>): void {
  if (loadEnv(env).mode === "live") resolveDbDriver(env);
}

/** Type guard: solo el contenedor live expone `gateways` y `gatewayCommands`. */
export function isLiveContainer(rt: AppContainer): rt is LiveRuntime["container"] {
  return "gateways" in rt && "gatewayCommands" in rt;
}
