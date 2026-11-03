import { Inngest } from "inngest";

export const inngest = new Inngest({
  id: "agency-core",
  name: "Agency Core",
});

/* ------------------------------------------------------------------ */
/  Funciones de Inngest                                                */
/* ------------------------------------------------------------------ */

export const processInbound = inngest.createFunction(
  { id: "process-inbound", triggers: [{ event: "inbound.received" }] },
  async ({ event, step }) => {
    // Persistir contacto, conversación y mensaje
    // Emitir ai.run.requested si automode es AI_ON
    return { processed: true };
  },
);

export const outboxRelay = inngest.createFunction(
  { id: "outbox-relay", triggers: [{ cron: "*/10 * * * *" }] },
  async ({ step }) => {
    // Reclamar mensajes del outbox y enviarlos por el canal
    return { processed: 0 };
  },
);

export const inboundReconcile = inngest.createFunction(
  { id: "inbound-reconcile", triggers: [{ cron: "*/1 * * * *" }] },
  async ({ step }) => {
    // Reemite eventos inbound no procesados
    return { processed: 0 };
  },
);

export const sourceSync = inngest.createFunction(
  { id: "source-sync", triggers: [{ event: "source.sync" }] },
  async ({ event, step }) => {
    // Sincronizar fuente de datos
    return { synced: 0 };
  },
);

export const aiPipeline = inngest.createFunction(
  { id: "ai-pipeline", triggers: [{ event: "ai.run.requested" }] },
  async ({ event, step }) => {
    // Pipeline: context -> analyzer -> generator -> validator -> policy -> dispatch
    return { completed: true };
  },
);

/* ------------------------------------------------------------------ */
/  Exportar todas las funciones para el handler                        */
/* ------------------------------------------------------------------ */

export const functions = [
  processInbound,
  outboxRelay,
  inboundReconcile,
  sourceSync,
  aiPipeline,
];
