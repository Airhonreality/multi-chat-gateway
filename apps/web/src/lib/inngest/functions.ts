import { Inngest } from "inngest";
import {
  aiPipelineJob,
  inboundReconcileJob,
  outboxRelayJob,
  processInboundJob,
  runMockSourceSync,
  type InboundJobData,
} from "@agency/mock";
import { getRuntime } from "@/lib/runtime";

/**
 * Funciones de Inngest. Cada una delega en el trabajo compartido de packages/mock (el mismo que
 * usa el JobPort en proceso del modo mock) dentro de `step.run`. Un paso reintentado repite
 * solo su trabajo, y cada trabajo es idempotente:
 *  - process-inbound: ingestInbound deduplica por (canal, providerEventId).
 *  - outbox-relay: reclama con lease; un elemento ya cerrado no se envía de nuevo.
 *  - inbound-reconcile: reprocesa solo eventos sin processed_at, sin duplicar mensajes.
 *  - source-sync: caso de uso de E10 (lotes reanudables, filas inválidas por fila).
 *  - ai-pipeline: stub explícito (NOT_IMPLEMENTED), ver docs/decisions/e6.
 */

/**
 * Cliente de Inngest. En desarrollo usa el servidor local (`inngest dev`), que no pide clave de
 * firma ni cuenta. En producción `isDev` es false y exige INNGEST_SIGNING_KEY.
 */
export const inngest = new Inngest({
  id: "agency-core",
  name: "Agency Core",
  isDev: process.env.NODE_ENV !== "production",
});

export const processInbound = inngest.createFunction(
  {
    id: "process-inbound",
    triggers: [{ event: "inbound.received" }],
    // Una conversación se procesa en serie; conversaciones distintas, en paralelo (doc 03, 3).
    concurrency: { key: "event.data.conversationKey", limit: 1 },
  },
  async ({ event, step }) => {
    const data = event.data as InboundJobData;
    const { container } = await getRuntime();
    const result = await step.run("ingest", () => processInboundJob(container, data));
    return result;
  },
);

export const outboxRelay = inngest.createFunction(
  { id: "outbox-relay", triggers: [{ cron: "*/10 * * * *" }, { event: "outbox.kick" }] },
  async ({ step }) => {
    const { container } = await getRuntime();
    return step.run("relay", () => outboxRelayJob(container));
  },
);

export const inboundReconcile = inngest.createFunction(
  { id: "inbound-reconcile", triggers: [{ cron: "* * * * *" }] },
  async ({ step }) => {
    const { container } = await getRuntime();
    return step.run("reconcile", () => inboundReconcileJob(container, 1));
  },
);

export const sourceSync = inngest.createFunction(
  { id: "source-sync", triggers: [{ event: "source.sync" }] },
  async ({ event, step }) => {
    const data = event.data as { sourceId?: unknown; forceFull?: unknown };
    const sourceId = String(data.sourceId ?? "");
    const forceFull = data.forceFull === true;
    const { container } = await getRuntime();
    // Caso de uso de core (E10): filas inválidas por fila, la pasada continúa; el resumen cuenta ok/inválidas/omitidas.
    return step.run("sync", () => runMockSourceSync(container, { sourceId, forceFull }));
  },
);

export const aiPipeline = inngest.createFunction(
  { id: "ai-pipeline", triggers: [{ event: "ai.run.requested" }] },
  async ({ event, step }) => {
    const runId = String((event.data as { runId?: unknown }).runId ?? "");
    return step.run("pipeline", () => aiPipelineJob(runId));
  },
);

export const functions = [
  processInbound,
  outboxRelay,
  inboundReconcile,
  sourceSync,
  aiPipeline,
];
