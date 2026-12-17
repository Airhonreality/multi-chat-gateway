import { NonRetriableError } from "inngest";
import type { AppRuntime } from "@/lib/runtime";

/**
 * Selección de la sincronización de fuentes (`source-sync`) según el modo del contenedor.
 *
 * - mock (DATA_MODE=mock): usa las fuentes de fixture de packages/mock (CSV, API REST simulada). Es el
 *   sustituto de desarrollo y de pruebas. `loadEnv` impide DATA_MODE=mock con NODE_ENV=production, así
 *   que nunca se activa en producción.
 * - live (DATA_MODE=live): NO hay almacén ni conectores reales de fuentes en el repositorio (no existe
 *   un adaptador de data_sources / data_source_syncs sobre Postgres). Ejecutar los fixtures contra la
 *   base real escribiría datos de demostración en una organización real, así que el trabajo falla de
 *   forma explícita y no reintentable. Cuando exista el conector real, sustituye la rama live aquí.
 */
export const SOURCE_SYNC_NOT_CONNECTED = "SOURCE_SYNC_NOT_CONNECTED";

export class SourceSyncNotConnectedError extends NonRetriableError {
  readonly code = SOURCE_SYNC_NOT_CONNECTED;

  constructor() {
    super(
      "source-sync: no hay conectores reales de fuentes en este despliegue (DATA_MODE=live). No se sincronizó nada.",
    );
    this.name = "SourceSyncNotConnectedError";
  }
}

export async function runSourceSyncForRuntime<I, R>(
  runtime: AppRuntime,
  input: I,
  fixtureSync: (container: AppRuntime["container"], input: I) => Promise<R>,
): Promise<R> {
  if (runtime.mode === "live") throw new SourceSyncNotConnectedError();
  return fixtureSync(runtime.container, input);
}
