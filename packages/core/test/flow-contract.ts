import { describe, expect, it } from "vitest";
import type { InboundEventV1 } from "@agency/contracts";
import {
  AI_RUN_REQUESTED_EVENT,
  aiRunEventIdOf,
  applyDeliveryStatus,
  approveAiDraft,
  dispatchMessage,
  ingestInbound,
  rejectAiDraft,
  relayOutbox,
  runAiRequest,
  type AiBudgetPort,
  type AiPipelineConfig,
  type AiDraftReads,
  type AiDraftRepository,
  type AiRunDedupePort,
  type AiRunRepository,
  type ApplicationPorts,
  type AiRun,
  type ChannelPort,
  type Clock,
  type DocumentSearchPort,
  type IdGenerator,
  type JobPort,
  type LLMPort,
  type MessageReceiptRepository,
} from "../src";

/**
 * Flujo de caso de uso completo (E5, paridad mock y live). El mismo guion corre contra cada
 * contenedor: sembrar, recibir un inbound, emitir ai.run, aplicar una decisión sobre borrador,
 * enviar la respuesta del operador y aplicar los recibos delivered y read por providerMessageId.
 * Solo usa puertos de core; cada implementación aporta el contenedor y el objetivo de la prueba.
 */

/** Contenedor con la forma común a MockContainer y LiveContainer. */
export type FlowContainer = ApplicationPorts & {
  channel: ChannelPort & { recordInbound(conversationId: string, at: Date): void };
  clock: Clock;
  ids: IdGenerator;
  llm: LLMPort;
  documents: DocumentSearchPort;
  aiBudget: AiBudgetPort;
  aiRunDedupe: AiRunDedupePort;
  aiRuns: AiRunRepository & { listRunning(organizationId: string): Promise<AiRun[]> };
  aiDrafts: AiDraftRepository & AiDraftReads;
  seedFixtures(): Promise<void>;
};

export interface FlowTarget {
  organizationId: string;
  otherOrganizationId: string;
  channelId: string;
  /** Conversación AI_ON de la organización principal, con contacto y teléfono de los fixtures. */
  conversationId: string;
  contactExternalId: string;
  contactName: string;
}

export interface FlowHarness {
  c: FlowContainer;
  receipts: MessageReceiptRepository;
  target: FlowTarget;
  close(): Promise<void>;
}

/** Configuración del motor para el flujo: la misma que el modo mock, sin depender de packages/mock. */
const FLOW_AI_CONFIG: AiPipelineConfig = {
  persona: { defaultMode: "auto_send", actionModes: {}, prohibitedTerms: ["garantía total"] },
  language: "es",
  channelMaxTextLength: 4096,
  maxContextTokens: 1500,
  maxContextMessages: 30,
  dailyLimitMicroUsd: BigInt(5_000_000),
  pricing: {
    analyzer: { inputPerMTokMicroUsd: 1_000_000, outputPerMTokMicroUsd: 4_000_000 },
    generator: { inputPerMTokMicroUsd: 3_000_000, outputPerMTokMicroUsd: 15_000_000 },
    validator: { inputPerMTokMicroUsd: 1_000_000, outputPerMTokMicroUsd: 4_000_000 },
  },
  timeoutMs: 5_000,
  totalTimeoutMs: 20_000,
  maxRewrites: 1,
  staleAfterDays: 30,
};

/** Cola de eventos que registra lo que el caso de uso emite por el puerto de jobs. */
class RecordingJobs implements JobPort {
  readonly events: Array<{ id: string; name: string; data: unknown }> = [];
  async emit(event: { id: string; name: string; data: unknown }): Promise<void> {
    this.events.push(event);
  }
}

export function flowContract(
  name: string,
  makeHarness: () => Promise<FlowHarness>,
  suite: typeof describe = describe,
): void {
  suite(`flujo de caso de uso completo: ${name}`, () => {
    it("recibe, emite ai.run, decide, envía y concilia recibos por providerMessageId", async () => {
      const h = await makeHarness();
      try {
        await runFlow(h);
      } finally {
        await h.close();
      }
    }, 60_000);
  });
}

async function runFlow({ c, receipts, target: t }: FlowHarness): Promise<void> {
  const org = t.organizationId;
  const other = t.otherOrganizationId;
  const workerId = "flow-worker";

  // 1. Sembrar.
  await c.seedFixtures();
  const seeded = await c.conversations.findById(t.conversationId, org);
  expect(seeded?.automode).toBe("AI_ON");
  expect(await c.conversations.findById(t.conversationId, other)).toBeNull();

  // 2. Recibir un mensaje entrante del contacto (webhook ya verificado).
  const jobs = new RecordingJobs();
  const at = c.clock.now();
  const event: InboundEventV1 = {
    schemaVersion: 1,
    organizationId: org,
    channelId: t.channelId,
    provider: "simulated",
    providerEventId: "flow-in-1",
    providerMessageId: "sim-in-flow-in-1",
    externalContactId: t.contactExternalId,
    contactDisplayName: t.contactName,
    occurredAt: at.toISOString(),
    direction: "inbound",
    content: { type: "text", text: "¿Cuánto cuesta el mueble 1?" },
  };
  const ingest = await ingestInbound(
    { event, organizationId: org, channelId: t.channelId, signatureVerified: true },
    { ...c, jobs },
  );
  if (!ingest.ok) throw new Error(ingest.error.message);
  expect(ingest.value.isDuplicate).toBe(false);
  expect(ingest.value.routedToAi).toBe(true);
  const inboundId = ingest.value.messageId!;
  expect(ingest.value.conversationId).toBe(t.conversationId);
  c.channel.recordInbound(t.conversationId, at);

  const inbound = await c.messages.findById(inboundId, org);
  expect(inbound).toMatchObject({ direction: "inbound", authorType: "contact", status: "received" });

  // Reenviar el mismo webhook no crea otro mensaje.
  const again = await ingestInbound(
    { event, organizationId: org, channelId: t.channelId, signatureVerified: true },
    { ...c, jobs },
  );
  expect(again.ok && again.value.isDuplicate).toBe(true);

  // 3. Emitir ai.run.requested y ejecutar el pipeline con ese evento.
  expect(jobs.events).toHaveLength(1);
  const aiEvent = jobs.events[0]!;
  expect(aiEvent.name).toBe(AI_RUN_REQUESTED_EVENT);
  expect(aiEvent.id).toBe(aiRunEventIdOf(inboundId));
  const aiDeps = { ...c, budget: c.aiBudget, aiRunDedupe: c.aiRunDedupe };
  const aiData = aiEvent.data as { eventKey: string; organizationId: string; conversationId: string };
  const run = await runAiRequest(aiData, aiDeps, FLOW_AI_CONFIG);
  if (!run.ok) throw new Error(run.error.message);
  expect(["sent", "draft", "escalated"]).toContain(run.value.status);
  // El mismo evento no ejecuta dos veces.
  const dup = await runAiRequest(aiData, aiDeps, FLOW_AI_CONFIG);
  expect(dup.ok && dup.value.status).toBe("duplicate");
  expect(await c.aiRuns.listRunning(org)).toEqual([]);

  // 4. Decisión sobre borradores: aprobar uno con texto corregido y rechazar otro.
  const draftId = await c.aiDrafts.create({
    organizationId: org,
    conversationId: t.conversationId,
    messageId: null,
    aiRunId: null,
    reason: "approval_required",
    body: "Le confirmo el precio del mueble 1.",
    actions: [],
    status: "pending",
    decidedByMembershipId: null,
    decidedAt: null,
  });
  const rejectId = await c.aiDrafts.create({
    organizationId: org,
    conversationId: t.conversationId,
    messageId: null,
    aiRunId: null,
    reason: "approval_required",
    body: "Borrador que el operador descarta.",
    actions: [],
    status: "pending",
    decidedByMembershipId: null,
    decidedAt: null,
  });
  const approved = await approveAiDraft(
    { organizationId: org, draftId, editedBody: "Le confirmo el precio del mueble 1 tras revisarlo.", actorMembershipId: null },
    aiDeps,
  );
  if (!approved.ok) throw new Error(approved.error.message);
  expect(approved.value.edited).toBe(true);
  const approvedMessageId = approved.value.messageId;
  expect((await c.aiDrafts.findById(draftId, org))?.status).toBe("approved");

  const rejected = await rejectAiDraft({ organizationId: org, draftId: rejectId, actorMembershipId: null }, aiDeps);
  expect(rejected.ok).toBe(true);
  expect((await c.aiDrafts.findById(rejectId, org))?.status).toBe("rejected");
  const twice = await approveAiDraft(
    { organizationId: org, draftId: rejectId, editedBody: null, actorMembershipId: null },
    aiDeps,
  );
  expect(twice.ok ? null : twice.error.code).toBe("DRAFT_NOT_PENDING");

  // 5. Entregar al canal lo que quedó en el outbox (borrador aprobado y, si lo hubo, la IA).
  const relay1 = await relayOutbox({ workerId, limit: 50 }, { ...c, random: () => 0.5 });
  if (!relay1.ok) throw new Error(relay1.error.message);
  expect(relay1.value.claimed).toBeGreaterThanOrEqual(1);
  const approvedSent = await c.messages.findById(approvedMessageId, org);
  expect(approvedSent).toMatchObject({ direction: "outbound", authorType: "human", status: "sent" });
  expect(approvedSent?.providerMessageId).toEqual(expect.any(String));

  // 6. Respuesta del operador en la conversación (la ventana sigue abierta).
  const sent = await dispatchMessage(
    {
      organizationId: org,
      conversationId: t.conversationId,
      intent: { kind: "text", text: "Gracias por escribir. Le llamamos hoy." },
      actor: "human",
      expectedVersion: null,
      actorMembershipId: null,
    },
    { ...c },
  );
  if (!sent.ok) throw new Error(sent.error.message);
  expect(sent.value.canceled).toBe(false);
  const operatorId = sent.value.messageId!;
  const relay2 = await relayOutbox({ workerId, limit: 50 }, { ...c, random: () => 0.5 });
  if (!relay2.ok) throw new Error(relay2.error.message);
  const operatorSent = await c.messages.findById(operatorId, org);
  expect(operatorSent).toMatchObject({ authorType: "human", status: "sent" });
  const pmid = operatorSent!.providerMessageId!;
  expect(pmid).toEqual(expect.any(String));

  // 7. Recibos de entrega por providerMessageId: delivered, read, y un delivered tardío no retrocede.
  const receipt = (status: "delivered" | "read" | "failed", providerMessageId = pmid) =>
    applyDeliveryStatus(
      { organizationId: org, providerMessageId, status, occurredAt: c.clock.now(), errorCode: null },
      { uow: c.uow },
    );
  const delivered = await receipt("delivered");
  expect(delivered.ok ? delivered.value.outcome : null).toBe("applied");
  const read = await receipt("read");
  expect(read.ok ? read.value : null).toMatchObject({ outcome: "applied", status: "read" });
  const late = await receipt("delivered");
  expect(late.ok ? late.value.outcome : null).toBe("unchanged");
  const unknown = await receipt("delivered", "wamid.no-existe");
  expect(unknown.ok ? unknown.value.outcome : null).toBe("unknown_message");

  const final = await c.messages.findById(operatorId, org);
  expect(final?.status).toBe("read");
  expect(final?.deliveredAt).toBeInstanceOf(Date);
  expect(final?.readAt).toBeInstanceOf(Date);

  // 8. Estado final en la base: orden por seq, mensajes y estados persistidos.
  const list = await c.messages.findByConversation(t.conversationId, org);
  const seqs = list.map((m) => m.seq);
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  expect(new Set(seqs).size).toBe(seqs.length);
  const byId = new Map(list.map((m) => [m.id, m]));
  expect(byId.get(inboundId)?.body).toBe("¿Cuánto cuesta el mueble 1?");
  expect(byId.get(approvedMessageId)?.status).toBe("sent");
  expect(byId.get(operatorId)?.status).toBe("read");
  expect(operatorSent!.seq).toBeGreaterThan(inbound!.seq);

  // 9. Aislamiento: la otra organización no ve nada de la conversación ni del recibo.
  expect(await c.messages.findByConversation(t.conversationId, other)).toEqual([]);
  expect(await c.messages.findById(operatorId, other)).toBeNull();
  expect(await receipts.findByProviderMessageId(pmid, other)).toBeNull();
  expect(await c.aiDrafts.findById(draftId, other)).toBeNull();

  // 10. Sin pendientes en el outbox y presupuesto de IA legible.
  const relay3 = await relayOutbox({ workerId, limit: 50 }, { ...c, random: () => 0.5 });
  if (!relay3.ok) throw new Error(relay3.error.message);
  expect(relay3.value.claimed).toBe(0);
  expect(typeof (await c.aiBudget.spentOn(org, c.clock.now().toISOString().slice(0, 10)))).toBe("bigint");
}
