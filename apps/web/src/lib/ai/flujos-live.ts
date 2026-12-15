import { systemTimers, type FlujosPort } from "@agency/core";
import { isLiveContainer, type AppContainer } from "@/lib/runtime";
import { crearFlujosTurno } from "./flujos";
import { globalFetch } from "./adapter";

/**
 * Selector de flujos para una ejecución de IA. Solo en live: en mock devuelve undefined y el turno usa
 * el pipeline E9 (no hay tablas de ajustes ni de flujos en el contenedor mock).
 */
export function flujosForAiJob(container: AppContainer): FlujosPort | undefined {
  if (!isLiveContainer(container)) return undefined;
  return crearFlujosTurno({
    db: container.client.db,
    instance: container.instance,
    secretos: container.secretsPort,
    catalog: container.catalog,
    projects: container.projects,
    documents: container.documents,
    clock: container.clock,
    timers: systemTimers,
    fetch: globalFetch,
    entorno: process.env,
  });
}
