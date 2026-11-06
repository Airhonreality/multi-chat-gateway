import type { OutboundMessageV1 } from "@agency/contracts";
import type {
  AiDraftRepository,
  AiDraftReads,
  ApplicationPorts,
  ApproveAiDraftInput,
  ApproveAiDraftOutput,
  DispatchMessageInput,
  DispatchMessageOutput,
  IngestInboundInput,
  IngestInboundOutput,
  MessagingPorts,
  RelayOutboxInput,
  RelayOutboxOutput,
  RetryMessageInput,
  RetryMessageOutput,
  UseCaseResult,
} from "../application";
import type { ChannelPort, Clock, IdGenerator, JobPort } from "../ports";
import { err, ok } from "../ports";
import { channelIdentityId } from "../identity";
import { DEFAULT_RETRY_POLICY, backoffDelayMs, shouldRetry, type RetryPolicy } from "../jobs";
import {
  aiDraftCanTransition,
  isCustomerWindowOpen,
  type Conversation,
} from "../domain";
import type { AiDraftStatus } from "@agency/contracts";

/** Reloj e identificadores: inyectados, nunca globales. */
export interface RuntimeDeps {
  clock: Clock;
  ids: IdGenerator;
}

const OUTBOX_LEASE_SECONDS = 60;
const SEQ_RETRIES = 3;

/**
 * Reserva el siguiente seq y avanza la versión de la conversación con CAS sobre la versión
 * que se leyó. Devuelve null si otra escritura cambió la conversación entre la lectura y
 * la reserva; el llamador decide si reintenta, cancela o falla.
 */
async function reserveSeq(
  deps: Pick<ApplicationPorts, "conversations">,
  conversation: Conversation,
  automode: "AI_ON" | null,
): Promise<{ lastSeq: number; version: number } | null> {
  return deps.conversations.incrementSeqAndVersion(
    conversation.id,
    conversation.organizationId,
    conversation.version,
    automode,
  );
}

/**
 * Reserva con reintento para las acciones del operador que no fijan versión (envío sin
 * `expectedVersion`, aprobación de borrador, reintento). Si otra escritura avanzó la versión
 * entre la lectura y la reserva, se vuelve a leer y se reintenta. La IA no usa esta función:
 * su envío depende de la versión con la que empezó y se cancela si cambió.
 */
async function reserveSeqForOperator(
  deps: Pick<ApplicationPorts, "conversations">,
  conversationId: string,
  organizationId: string,
): Promise<{ conversation: Conversation; lastSeq: number; version: number } | null> {
  for (let attempt = 0; attempt < SEQ_RETRIES; attempt++) {
    const current = await deps.conversations.findById(conversationId, organizationId);
    if (!current) return null;
    const reserved = await reserveSeq(deps, current, null);
    if (reserved) return { conversation: current, ...reserved };
  }
  return null;
}

/** Escribe el mensaje saliente de texto en cola y encola su envío en el outbox. */
async function queueText(
  deps: MessagingPorts & RuntimeDeps,
  p: {
    conversation: Conversation;
    seq: number;
    text: string;
    authorType: "human" | "ai";
    authorMembershipId: string | null;
    aiRunId: string | null;
  },
): Promise<string> {
  const now = deps.clock.now();
  const messageId = deps.ids.next();
  const clientRef = deps.ids.next();
  const content = { type: "text" as const, text: p.text };

  await deps.messages.save({
    id: messageId,
    organizationId: p.conversation.organizationId,
    conversationId: p.conversation.id,
    seq: p.seq,
    direction: "outbound",
    authorType: p.authorType,
    authorMembershipId: p.authorMembershipId,
    aiRunId: p.aiRunId,
    contentType: "text",
    body: p.text,
    content,
    status: "queued",
    providerMessageId: null,
    clientRef,
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    createdAt: now,
  });

  const payload: OutboundMessageV1 = {
    schemaVersion: 1,
    conversationId: p.conversation.id,
    clientRef,
    content,
  };
  await deps.outbox.insert({
    organizationId: p.conversation.organizationId,
    aggregateType: "message",
    aggregateId: messageId,
    kind: "message.send",
    payload,
    dedupeKey: `message.send:${messageId}`,
    status: "pending",
    attempts: 0,
    nextAttemptAt: now,
    claimedBy: null,
    claimedUntil: null,
    lastError: null,
  });

  const latest = await deps.conversations.findById(p.conversation.id, p.conversation.organizationId);
  if (latest) {
    await deps.conversations.save({ ...latest, lastMessageAt: now, updatedAt: now });
  }
  return messageId;
}

/* ------------------------------------------------------------------ */
/*  Recibir mensaje entrante                                          */
/* ------------------------------------------------------------------ */

export interface IngestInboundOptions {
  /**
   * Lo activa el barrido de reconciliación para eventos crudos sin `processed_at`. Si el mensaje
   * ya existe (clientRef = providerEventId) solo se marca el evento; si no, se completa la ingesta.
   */
  resumeUnprocessed?: boolean;
}

/** Nombre del evento que pide una ejecución del pipeline de IA (lo consume la función ai-pipeline). */
export const AI_RUN_REQUESTED_EVENT = "ai.run.requested";

/**
 * Id del evento `ai.run.requested` de un mensaje entrante. Es determinista por mensaje: el mismo
 * mensaje produce siempre el mismo id, y el pipeline de IA deduplica por ese id (ver ai-run.ts).
 */
export function aiRunEventIdOf(messageId: string): string {
  return `ai-run:${messageId}`;
}

/**
 * Pide la ejecución de IA para un mensaje entrante de una conversación en AI_ON. Va por el puerto
 * de jobs; si el puerto no está conectado, no hace nada (el llamador decide si eso es un error).
 */
async function requestAiRun(
  deps: { jobs?: JobPort },
  p: { organizationId: string; conversationId: string; messageId: string },
): Promise<void> {
  if (!deps.jobs) return;
  const id = aiRunEventIdOf(p.messageId);
  // `eventKey` repite el id del evento: el manejador en proceso no recibe el id, y la función de
  // Inngest lo toma de event.id (mismo valor).
  await deps.jobs.emit({
    id,
    name: AI_RUN_REQUESTED_EVENT,
    data: { eventKey: id, organizationId: p.organizationId, conversationId: p.conversationId },
  });
}

/**
 * Ingesta de un evento del canal. Idempotente por (canal, id externo): un reenvío del mismo
 * webhook no crea un segundo mensaje. Crea la conversación y el contacto si no existen.
 *
 * Si la conversación está en AI_ON, emite `ai.run.requested` (id = mensaje) después de persistir el
 * mensaje y antes de marcar el evento como procesado. Si la emisión lanza, el evento queda sin
 * `processed_at` y el barrido de reconciliación lo reintenta sin crear otro mensaje; ese reintento
 * vuelve a emitir con el mismo id, y el pipeline de IA lo deduplica.
 */
export async function ingestInbound(
  input: IngestInboundInput,
  deps: Pick<ApplicationPorts, "conversations" | "messages" | "inboundEvents" | "contacts"> &
    RuntimeDeps & { jobs?: JobPort },
  options: IngestInboundOptions = {},
): Promise<UseCaseResult<IngestInboundOutput>> {
  const { event, organizationId, channelId } = input;
  if (event.organizationId !== organizationId || event.channelId !== channelId) {
    return err({
      code: "SCOPE_MISMATCH",
      message: "El evento no pertenece a la organización o al canal indicados",
    });
  }
  if (!input.signatureVerified) {
    return err({ code: "SIGNATURE_INVALID", message: "La firma del proveedor no está verificada" });
  }

  const inserted = await deps.inboundEvents.insertIdempotent({
    organizationId,
    channelId,
    providerEventId: event.providerEventId,
    payloadRaw: event,
    signatureVerified: true,
    processedAt: null,
  });
  const duplicate: UseCaseResult<IngestInboundOutput> = ok({
    conversationId: null,
    messageId: null,
    isDuplicate: true,
    routedToAi: false,
  });
  if (!inserted.inserted && !options.resumeUnprocessed) return duplicate;

  const now = deps.clock.now();
  const occurredAt = new Date(event.occurredAt);
  const identityId = channelIdentityId(organizationId, event.externalContactId);
  let conversation = await deps.conversations.findByChannelIdentity(channelId, identityId);
  if (conversation && conversation.organizationId !== organizationId) conversation = null;

  if (!inserted.inserted && conversation) {
    const existing = (await deps.messages.findByConversation(conversation.id, organizationId)).find(
      (m) => m.clientRef === event.providerEventId,
    );
    if (existing) {
      // Reconciliación: el mensaje existe pero el evento no se marcó. Si la IA está activa, la
      // emisión (mismo id) se repite; el pipeline la deduplica si ya corrió.
      if (conversation.automode === "AI_ON" && existing.direction === "inbound") {
        await requestAiRun(deps, { organizationId, conversationId: conversation.id, messageId: existing.id });
      }
      await deps.inboundEvents.markProcessed(inserted.id);
      return duplicate;
    }
  }

  if (!conversation) {
    const contactId = deps.ids.next();
    await deps.contacts.upsert({
      id: contactId,
      organizationId,
      displayName: event.contactDisplayName ?? event.externalContactId,
      phoneE164: null,
      email: null,
      tags: [],
      stageId: null,
      projectId: null,
      segment: "lead",
      notesPinned: null,
      createdAt: now,
      updatedAt: now,
    });
    conversation = {
      id: deps.ids.next(),
      organizationId,
      channelId,
      contactId,
      identityId,
      automode: "HUMAN",
      automodeReason: null,
      version: 0,
      lastSeq: 0,
      lastMessageAt: null,
      lastInboundAt: null,
      assigneeMembershipId: null,
      status: "open",
      unreadCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await deps.conversations.save(conversation);
  }

  let reserved: { lastSeq: number; version: number } | null = null;
  for (let attempt = 0; attempt < SEQ_RETRIES && !reserved; attempt++) {
    const current = await deps.conversations.findById(conversation.id, organizationId);
    if (!current) break;
    conversation = current;
    reserved = await reserveSeq(deps, current, null);
  }
  if (!reserved) {
    return err({ code: "CONCURRENT_UPDATE", message: "La conversación cambió durante la ingesta" });
  }

  const messageId = deps.ids.next();
  await deps.messages.save({
    id: messageId,
    organizationId,
    conversationId: conversation.id,
    seq: reserved.lastSeq,
    direction: "inbound",
    authorType: "contact",
    authorMembershipId: null,
    aiRunId: null,
    contentType: event.content.type,
    body: event.content.type === "text" ? event.content.text : null,
    content: event.content,
    status: "received",
    providerMessageId: event.providerMessageId,
    clientRef: event.providerEventId,
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    createdAt: now,
  });

  const latest = await deps.conversations.findById(conversation.id, organizationId);
  if (!latest) return err({ code: "NOT_FOUND", message: "Conversación no encontrada tras la ingesta" });
  await deps.conversations.save({
    ...latest,
    lastInboundAt: occurredAt,
    lastMessageAt: occurredAt,
    unreadCount: latest.unreadCount + 1,
    status: "open",
    updatedAt: now,
  });
  const routedToAi = latest.automode === "AI_ON";
  if (routedToAi) {
    await requestAiRun(deps, { organizationId, conversationId: latest.id, messageId });
  }
  await deps.inboundEvents.markProcessed(inserted.id);

  return ok({
    conversationId: latest.id,
    messageId,
    isDuplicate: false,
    routedToAi,
  });
}

/* ------------------------------------------------------------------ */
/*  Responder (operador o IA)                                         */
/* ------------------------------------------------------------------ */

/**
 * Crea un mensaje saliente de texto y lo encola. La IA solo envía si la conversación está
 * en AI_ON y la versión coincide; si el operador escribió en medio, el envío de la IA se cancela.
 */
export async function dispatchMessage(
  input: DispatchMessageInput,
  deps: MessagingPorts & RuntimeDeps,
): Promise<UseCaseResult<DispatchMessageOutput>> {
  const text = input.intent.text.trim();
  if (text === "") return err({ code: "EMPTY_BODY", message: "El mensaje está vacío" });

  const conversation = await deps.conversations.findById(input.conversationId, input.organizationId);
  if (!conversation) return err({ code: "NOT_FOUND", message: "Conversación no encontrada" });

  const cancel = (reason: string): UseCaseResult<DispatchMessageOutput> =>
    ok({ messageId: null, seq: null, version: null, canceled: true, reason });

  if (input.actor === "ai") {
    if (conversation.automode !== "AI_ON") return cancel("AUTOMODE_HUMAN");
    if (input.expectedVersion !== conversation.version) return cancel("VERSION_CONFLICT");
  } else if (input.expectedVersion !== null && input.expectedVersion !== conversation.version) {
    return err({ code: "CONCURRENT_UPDATE", message: "La conversación cambió; recarga antes de enviar" });
  }

  if (!isCustomerWindowOpen(conversation.lastInboundAt, deps.clock.now())) {
    if (input.actor === "ai") return cancel("WINDOW_CLOSED");
    return err({
      code: "WINDOW_CLOSED",
      message: "La ventana de 24 h está cerrada; solo se pueden enviar plantillas",
    });
  }

  let reserved: { lastSeq: number; version: number } | null;
  let target = conversation;
  if (input.actor === "human" && input.expectedVersion === null) {
    const retried = await reserveSeqForOperator(deps, conversation.id, input.organizationId);
    reserved = retried && { lastSeq: retried.lastSeq, version: retried.version };
    if (retried) target = retried.conversation;
  } else {
    reserved = await reserveSeq(deps, conversation, input.actor === "ai" ? "AI_ON" : null);
  }
  if (!reserved) {
    if (input.actor === "ai") return cancel("VERSION_CONFLICT");
    return err({ code: "CONCURRENT_UPDATE", message: "La conversación cambió; recarga antes de enviar" });
  }

  const messageId = await queueText(deps, {
    conversation: target,
    seq: reserved.lastSeq,
    text,
    authorType: input.actor,
    authorMembershipId: input.actor === "human" ? input.actorMembershipId : null,
    aiRunId: null,
  });
  return ok({
    messageId,
    seq: reserved.lastSeq,
    version: reserved.version,
    canceled: false,
    reason: null,
  });
}

/* ------------------------------------------------------------------ */
/*  Borradores de IA                                                  */
/* ------------------------------------------------------------------ */

/**
 * Aprueba un borrador pendiente y lo envía. Con `editedBody` el operador corrige el texto
 * antes de aprobar; el mensaje queda como autoría humana.
 */
export async function approveAiDraft(
  input: ApproveAiDraftInput,
  deps: MessagingPorts &
    RuntimeDeps & { aiDrafts: AiDraftRepository & AiDraftReads },
): Promise<UseCaseResult<ApproveAiDraftOutput>> {
  const draft = await deps.aiDrafts.findById(input.draftId, input.organizationId);
  if (!draft) return err({ code: "NOT_FOUND", message: "Borrador no encontrado" });
  if (!aiDraftCanTransition(draft.status as AiDraftStatus, "approved")) {
    return err({ code: "DRAFT_NOT_PENDING", message: "El borrador ya fue decidido" });
  }

  const edited = input.editedBody === null ? null : input.editedBody.trim();
  const body = edited ?? draft.body.trim();
  if (body === "") return err({ code: "EMPTY_BODY", message: "El texto del borrador está vacío" });

  const conversation = await deps.conversations.findById(draft.conversationId, input.organizationId);
  if (!conversation) return err({ code: "NOT_FOUND", message: "Conversación no encontrada" });
  if (!isCustomerWindowOpen(conversation.lastInboundAt, deps.clock.now())) {
    return err({ code: "WINDOW_CLOSED", message: "La ventana de 24 h está cerrada" });
  }

  const retried = await reserveSeqForOperator(deps, conversation.id, input.organizationId);
  if (!retried) return err({ code: "CONCURRENT_UPDATE", message: "La conversación cambió; recarga" });

  const isEdited = edited !== null && edited !== draft.body.trim();
  const messageId = await queueText(deps, {
    conversation: retried.conversation,
    seq: retried.lastSeq,
    text: body,
    authorType: isEdited ? "human" : "ai",
    authorMembershipId: isEdited ? input.actorMembershipId : null,
    aiRunId: draft.aiRunId,
  });
  await deps.aiDrafts.updateStatus(draft.id, "approved", input.actorMembershipId);
  return ok({ draftId: draft.id, messageId, edited: isEdited });
}

/* ------------------------------------------------------------------ */
/*  Reintentar un envío fallido                                       */
/* ------------------------------------------------------------------ */

/**
 * "Fallido" es terminal en la máquina de estados del mensaje. Reintentar crea un mensaje
 * nuevo con el mismo texto, de modo que el historial conserva el intento fallido.
 */
export async function retryMessage(
  input: RetryMessageInput,
  deps: MessagingPorts & RuntimeDeps,
): Promise<UseCaseResult<RetryMessageOutput>> {
  const failed = await deps.messages.findById(input.messageId, input.organizationId);
  if (!failed) return err({ code: "NOT_FOUND", message: "Mensaje no encontrado" });
  if (
    failed.direction !== "outbound" ||
    failed.status !== "failed" ||
    failed.contentType !== "text" ||
    failed.body === null
  ) {
    return err({ code: "MESSAGE_NOT_RETRYABLE", message: "Solo se reintentan textos fallidos" });
  }

  const conversation = await deps.conversations.findById(failed.conversationId, input.organizationId);
  if (!conversation) return err({ code: "NOT_FOUND", message: "Conversación no encontrada" });
  if (!isCustomerWindowOpen(conversation.lastInboundAt, deps.clock.now())) {
    return err({ code: "WINDOW_CLOSED", message: "La ventana de 24 h está cerrada" });
  }

  const retried = await reserveSeqForOperator(deps, conversation.id, input.organizationId);
  if (!retried) return err({ code: "CONCURRENT_UPDATE", message: "La conversación cambió; recarga" });

  const messageId = await queueText(deps, {
    conversation: retried.conversation,
    seq: retried.lastSeq,
    text: failed.body,
    authorType: failed.authorType === "ai" ? "ai" : "human",
    authorMembershipId: failed.authorMembershipId,
    aiRunId: failed.aiRunId,
  });
  return ok({ messageId });
}

/* ------------------------------------------------------------------ */
/*  Relay del outbox                                                  */
/* ------------------------------------------------------------------ */

/** Política de reintentos y fuente de azar del relay. Por defecto, la de docs/03 (8 intentos). */
export interface RelayPolicyDeps {
  retry?: RetryPolicy;
  /** Devuelve un valor en [0, 1). Inyectable para que las pruebas sean deterministas. */
  random?: () => number;
}

/**
 * Reclama elementos pendientes del outbox y los envía por el canal.
 *
 * - Éxito: mensaje `sent` (o `unknown` sin id de proveedor) y elemento `done`.
 * - Error permanente, o transitorio agotados los intentos: mensaje `failed` y elemento `dead`.
 * - Error transitorio con intentos restantes: el elemento vuelve a `retry` con
 *   `nextAttemptAt = clock.now() + backoff`. El mensaje sigue en `sending` hasta el desenlace.
 *
 * Revalidación al reclamar: un mensaje en `queued`, o en `sending` con intentos previos (reintento
 * propio tras un error transitorio), se envía. Cualquier otro estado cierra el elemento sin enviar.
 */
export async function relayOutbox(
  input: RelayOutboxInput,
  deps: MessagingPorts & RuntimeDeps & { channel: ChannelPort } & RelayPolicyDeps,
): Promise<UseCaseResult<RelayOutboxOutput>> {
  const policy = deps.retry ?? DEFAULT_RETRY_POLICY;
  const random = deps.random ?? Math.random;
  const now = deps.clock.now();
  const items = await deps.outbox.claimPending(input.limit, input.workerId, OUTBOX_LEASE_SECONDS);
  const summary: RelayOutboxOutput = { claimed: items.length, sent: 0, unknown: 0, failed: 0 };

  for (const item of items) {
    const messageId = item.aggregateId;
    if (item.kind !== "message.send" || messageId === null) {
      await deps.outbox.markDead(item.id, { code: "UNSUPPORTED_ITEM" });
      summary.failed += 1;
      continue;
    }

    const message = await deps.messages.findById(messageId, item.organizationId);
    if (!message) {
      await deps.outbox.markDead(item.id, { code: "MESSAGE_NOT_FOUND" });
      summary.failed += 1;
      continue;
    }
    const isOwnRetry = message.status === "sending" && item.attempts > 0;
    if (message.status !== "queued" && !isOwnRetry) {
      await deps.outbox.markDone(item.id);
      continue;
    }

    const attempt = item.attempts + 1;
    if (message.status !== "sending") {
      await deps.messages.updateStatus(message.id, item.organizationId, "sending");
    }
    const result = await deps.channel.send(item.payload as OutboundMessageV1, {
      organizationId: item.organizationId,
      conversationId: message.conversationId,
      actor: message.authorType === "ai" ? "ai" : "human",
      expectedVersion: null,
    });

    if (!result.ok) {
      if (shouldRetry(attempt, policy, result.error.retryable)) {
        const delay = backoffDelayMs(attempt, policy, random);
        await deps.outbox.markRetry(item.id, new Date(now.getTime() + delay), result.error);
        continue;
      }
      await deps.messages.updateStatus(message.id, item.organizationId, "failed", null, result.error);
      await deps.outbox.markDead(item.id, result.error);
      summary.failed += 1;
      continue;
    }

    const providerMessageId = result.value.providerMessageId;
    if (providerMessageId === null) {
      await deps.messages.updateStatus(message.id, item.organizationId, "unknown", null, null);
      summary.unknown += 1;
    } else {
      await deps.messages.updateStatus(message.id, item.organizationId, "sent", providerMessageId, null);
      summary.sent += 1;
    }
    await deps.outbox.markDone(item.id);
  }
  return ok(summary);
}

/* ------------------------------------------------------------------ */
/*  Rechazar borrador de IA                                           */
/* ------------------------------------------------------------------ */

export interface RejectAiDraftInput {
  organizationId: string;
  draftId: string;
  actorMembershipId: string | null;
}

/** Rechaza un borrador pendiente. No envía nada. */
export async function rejectAiDraft(
  input: RejectAiDraftInput,
  deps: { aiDrafts: AiDraftRepository & AiDraftReads },
): Promise<UseCaseResult<{ draftId: string }>> {
  const draft = await deps.aiDrafts.findById(input.draftId, input.organizationId);
  if (!draft) return err({ code: "NOT_FOUND", message: "Borrador no encontrado" });
  if (!aiDraftCanTransition(draft.status as AiDraftStatus, "rejected")) {
    return err({ code: "DRAFT_NOT_PENDING", message: "El borrador ya fue decidido" });
  }
  await deps.aiDrafts.updateStatus(draft.id, "rejected", input.actorMembershipId);
  return ok({ draftId: draft.id });
}
