import { Inngest } from "inngest";
import {
  aiPipelineJob,
  inboundReconcileJob,
  outboxRelayJob,
  processInboundJob,
  runMockSourceSync,
  type InboundJobData,
} from "@agency/mock";
import { reapStaleDeliveredCommands } from "@agency/db";
import { aiPipelineConfigFor } from "@/lib/ai-config";
import { aiBudgetFallbackMicroUsd, getRuntime, isLiveContainer } from "@/lib/runtime";
import { runSourceSyncForRuntime } from "@/lib/inngest/source-sync";

/**
 * Funciones de Inngest. Cada una delega en el trabajo compartido de packages/mock (el mismo que
 * usa el JobPort en proceso del modo mock) dentro de `step.run`. Un paso reintentado repite
 * solo su trabajo, y cada trabajo es idempotente:
 *  - process-inbound: ingestInbound deduplica por (canal, providerEventId).
 *  - outbox-relay: reclama con lease; un elemento ya cerrado no se envía de nuevo.
 *  - inbound-reconcile: reprocesa solo eventos sin processed_at, sin duplicar mensajes.
 *  - source-sync: caso de uso de E10 (lotes reanudables, filas inválidas por fila).
 *  - ai-pipeline: pipeline de IA de core con LLM simulado en mock; idempotente por id de evento (E9).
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
    const runtime = await getRuntime();
    // Caso de uso de core (E10) con fixtures solo en DATA_MODE=mock. En live falla de forma explícita (source-sync.ts).
    return step.run("sync", () =>
      runSourceSyncForRuntime(runtime, { sourceId, forceFull }, (container, input) =>
        runMockSourceSync(container, input),
      ),
    );
  },
);

export const aiPipeline = inngest.createFunction(
  {
    id: "ai-pipeline",
    triggers: [{ event: "ai.run.requested" }],
    // Una conversación ejecuta un pipeline a la vez: dos respuestas en paralelo se pisarían (CAS).
    concurrency: { key: "event.data.conversationId", limit: 1 },
  },
  async ({ event, step }) => {
    const data = event.data as { organizationId?: unknown; conversationId?: unknown };
    const { container } = await getRuntime();
    // El id del evento es la clave de deduplicación: el mismo evento no ejecuta dos veces.
    const eventKey = typeof event.id === "string" ? event.id : "";
    const job = {
      eventKey,
      organizationId: String(data.organizationId ?? ""),
      conversationId: String(data.conversationId ?? ""),
    };
    // El presupuesto diario viene de /ajustes/ia (inyectado al núcleo); el respaldo es AI_BUDGET_USD_DAILY.
    return step.run("pipeline", async () =>
      aiPipelineJob(container, job, await aiPipelineConfigFor(container, aiBudgetFallbackMicroUsd())),
    );
  },
);

// Comandos del gateway entregados y sin acuse: pasan a unknown tras el plazo, nunca se reenvían.
export const gatewayCommandsReap = inngest.createFunction(
  { id: "gateway-commands-reap", triggers: [{ cron: "*/2 * * * *" }] },
  async ({ step }) => {
    const { container } = await getRuntime();
    if (!isLiveContainer(container)) return { reaped: 0 };
    const reaped = await step.run("reap", () => reapStaleDeliveredCommands(container.gatewayCommands, new Date()));
    return { reaped };
  },
);

export const functions = [
  processInbound,
  outboxRelay,
  inboundReconcile,
  sourceSync,
  aiPipeline,
  gatewayCommandsReap,
];
