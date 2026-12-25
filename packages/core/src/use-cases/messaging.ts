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
  TxRepos,
  UowPorts,
  UseCaseResult,
} from "../application";
import type { ChannelPort, Clock, IdGenerator, JobPort } from "../ports";
import { CHANNEL_UNAVAILABLE, err, ok } from "../ports";
import { channelIdentityId, phoneE164OfJid } from "../identity";
import { completeContactFromInbound, completeParticipantFromInbound, contactoDeIdentidad, nombreDeEntrante } from "./contact-completion";
import { routedPhoneJidOfLid } from "./lid-route";
import { DEFAULT_RETRY_POLICY, backoffDelayMs, shouldRetry, type RetryPolicy } from "../jobs";
import {
  aiDraftCanTransition,
  isCustomerWindowOpen,
  type Conversation,
  type Message,
} from "../domain";
import type { AiDraftStatus } from "@agency/contracts";
import { abortUseCase, inUnitOfWork, isUniqueViolation } from "./atomic";
import { drainPendingReceipts } from "./receipts";
import { avanzarUltimoMensaje } from "./ultimo-mensaje";
import { tipoDeContenidoVivo } from "../pipeline/tipo-contenido";
import { colocarMensajeEnOrden } from "./colocacion";

/** Reloj e identificadores: inyectados, nunca globales. */
export interface RuntimeDeps {
  clock: Clock;
  ids: IdGenerator;
}

const OUTBOX_LEASE_SECONDS = 60;
const SEQ_RETRIES = 3;
/** Intentos de la ingesta ante una carrera por clave única (ver ingestInboundOnce). */
const INGEST_ATTEMPTS = 3;
/** Motivo que queda en la conversación cuando un envío manual la pasa a modo humano (D-15). */
const HUMAN_REPLY_REASON = "Respuesta manual del operador";

/**
 * Reserva el siguiente seq y avanza la versión de la conversación con CAS sobre la versión
 * que se leyó. Devuelve null si otra escritura cambió la conversación entre la lectura y
 * la reserva; el llamador decide si reintenta, cancela o falla.
 */
async function reserveSeq(
  deps: Pick<TxRepos, "conversations">,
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
  deps: Pick<TxRepos, "conversations">,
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

/**
 * Escribe el mensaje saliente de texto en cola y encola su envío en el outbox. Debe llamarse
 * dentro de la unidad de trabajo del caso de uso (con los repositorios de la transacción).
 */
async function queueText(
  tx: Pick<TxRepos, "conversations" | "messages" | "outbox">,
  deps: RuntimeDeps,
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

  await tx.messages.save({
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
  await tx.outbox.insert({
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

  // Reservar no mueve la hora de la conversación (C8, D95): avanza cuando el envío llega a un estado contable.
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

/** Lo que la ingesta decide dentro de la transacción y ejecuta después del commit. */
interface IngestPlan {
  output: IngestInboundOutput;
  /** Pedir la ejecución de IA para este mensaje (fuera de la transacción). */
  aiRun: { conversationId: string; messageId: string } | null;
  /** Marcar el evento como procesado (después de emitir: si la emisión falla, el barrido reintenta). */
  markProcessedId: string | null;
}

/**
 * Ingesta de un evento del canal. Idempotente por (canal, id externo): un reenvío del mismo
 * webhook no crea un segundo mensaje. Crea la conversación y el contacto si no existen.
 *
 * Unidad de trabajo: evento, contacto, conversación, secuencia y mensaje se confirman juntos o
 * no se confirma nada. La emisión de `ai.run.requested` (id = mensaje) y la marca `processed_at`
 * van después del commit: si la emisión lanza, el evento queda sin `processed_at` y el barrido de
 * reconciliación lo reintenta sin crear otro mensaje; ese reintento emite con el mismo id, y el
 * pipeline de IA lo deduplica.
 */
export async function ingestInbound(
  input: IngestInboundInput,
  deps: Pick<ApplicationPorts, "conversations" | "messages" | "inboundEvents" | "contacts"> &
    RuntimeDeps & { jobs?: JobPort } & UowPorts,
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

  const planned = await ingestInboundOnce(input, deps, options);
  if (!planned.ok) return planned;
  const plan = planned.value;
  if (plan.aiRun) {
    await requestAiRun(deps, { organizationId, ...plan.aiRun });
  }
  if (plan.markProcessedId) {
    await deps.inboundEvents.markProcessed(plan.markProcessedId);
  }
  return ok(plan.output);
}

/**
 * Una unidad de trabajo de ingesta. Dos entregas de un contacto nuevo pueden crear el mismo hilo
 * a la vez: la segunda choca con la clave única (23505) y su transacción se deshace entera. Se
 * reintenta: el segundo intento encuentra el hilo ya confirmado por la otra entrega.
 */
async function ingestInboundOnce(
  input: IngestInboundInput,
  deps: Parameters<typeof planIngestInTx>[2] & UowPorts & Pick<ApplicationPorts, "conversations" | "messages" | "inboundEvents" | "contacts">,
  options: IngestInboundOptions,
): Promise<UseCaseResult<IngestPlan>> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await inUnitOfWork(deps, (tx) => planIngestInTx(tx, input, deps, options));
    } catch (error) {
      if (attempt >= INGEST_ATTEMPTS || !isUniqueViolation(error)) throw error;
    }
  }
}

/** Guarda el @lid del evento como identidad alternativa del contacto (si el repositorio lo soporta). */
async function saveLidAlias(
  tx: TxRepos,
  event: { organizationId: string; channelId: string; externalContactId: string },
  contactId: string | null,
  now: Date,
): Promise<void> {
  if (!contactId || !tx.contactIdentities) return;
  await tx.contactIdentities.saveAlias({
    organizationId: event.organizationId,
    contactId,
    channelId: event.channelId,
    externalId: event.externalContactId,
    seenAt: now,
  });
}

/** Parte transaccional de la ingesta. Todo lo que escribe va por `tx`. */
async function planIngestInTx(
  tx: TxRepos,
  input: IngestInboundInput,
  deps: RuntimeDeps,
  options: IngestInboundOptions,
): Promise<IngestPlan> {
  const { event, organizationId, channelId } = input;
  const inserted = await tx.inboundEvents.insertIdempotent({
    organizationId,
    channelId,
    providerEventId: event.providerEventId,
    payloadRaw: event,
    signatureVerified: true,
    processedAt: null,
  });
  const duplicate: IngestInboundOutput = {
    conversationId: null,
    messageId: null,
    isDuplicate: true,
    routedToAi: false,
    cursorSeq: null,
    reordered: false,
  };
  if (!inserted.inserted && !options.resumeUnprocessed) {
    return { output: duplicate, aiRun: null, markProcessedId: null };
  }

  const now = deps.clock.now();
  const occurredAt = new Date(event.occurredAt);
  const routedPhone = await routedPhoneJidOfLid(tx, {
    organizationId,
    channelId,
    externalId: event.externalContactId,
    alternate: event.alternateContactId,
  });
  const identityId = channelIdentityId(organizationId, routedPhone ?? event.externalContactId);
  let conversation = await tx.conversations.findByChannelIdentity(channelId, identityId);
  if (conversation && conversation.organizationId !== organizationId) conversation = null;
  if (conversation && routedPhone) {
    await saveLidAlias(tx, event, conversation.contactId, now);
  }

  if (!inserted.inserted && conversation) {
    const existing = (await tx.messages.findByConversation(conversation.id, organizationId)).find(
      (m) => m.clientRef === event.providerEventId,
    );
    if (existing) {
      // Reconciliación: el mensaje existe pero el evento no se marcó. Si la IA está activa, la
      // emisión (mismo id) se repite; el pipeline la deduplica si ya corrió.
      const aiRun =
        conversation.automode === "AI_ON" && existing.direction === "inbound" && !event.historical
          ? { conversationId: conversation.id, messageId: existing.id }
          : null;
      return { output: duplicate, aiRun, markProcessedId: inserted.id };
    }
  }

  // Mismo mensaje de WhatsApp ya guardado (p. ej. llegó antes por historial). La clave de deduplicación de un mensaje
  // es su id de WhatsApp (índice único canal + id; el historial guarda clientRef = id de WhatsApp), no el id del evento
  // (clientRef = providerEventId). Sin esta comprobación la inserción choca con el índice (23505) en vez de ser un
  // duplicado. Misma búsqueda por organización que usa la ingesta de historial.
  if (event.providerMessageId !== null) {
    const yaGuardado = await tx.receipts.findByProviderMessageId(event.providerMessageId, organizationId);
    if (yaGuardado) return { output: duplicate, aiRun: null, markProcessedId: inserted.id };
  }

  if (!conversation) {
    // Un contacto que ya es de este teléfono o de este @lid (el participante de un grupo, unidad 2g) se reutiliza: no se crea
    // otra fila. Sin él, el contacto se crea como antes.
    const existente = await contactoDeIdentidad(tx, {
      organizationId,
      channelId,
      jid: event.externalContactId,
      phoneE164: phoneE164OfJid(routedPhone ?? event.externalContactId),
    });
    const contactId = existente ?? deps.ids.next();
    if (!existente) {
      const nombreEntrante = nombreDeEntrante(event);
      await tx.contacts.upsert({
        id: contactId,
        organizationId,
        displayName: event.contactDisplayName ?? event.externalContactId,
        displayNameRango: nombreEntrante?.rango ?? null,
        displayNameMarca: nombreEntrante?.marca ?? null,
        // El teléfono lo fija completeContactFromInbound, que comprueba que no lo tenga otro contacto.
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
    }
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
    await tx.conversations.save(conversation);
    if (routedPhone) await saveLidAlias(tx, event, contactId, now);
  }
  // Conversación existente (p. ej. la que creó el historial): el teléfono y el nombre en vivo completan el contacto (DP2).
  await completeContactFromInbound(tx, organizationId, conversation.contactId, {
    phoneE164: phoneE164OfJid(routedPhone ?? event.externalContactId),
    nombre: nombreDeEntrante(event),
  }, now);
  // Participante de un mensaje de grupo (unidad 2f, D75): DP2 sobre su contacto. El remitente queda con el nombre resuelto.
  // Un chat individual no tiene participante: su mensaje no lleva remitente.
  const remitente = event.participant
    ? {
        senderJid: event.participant.jid,
        senderDisplayName: await completeParticipantFromInbound(tx, {
          organizationId,
          channelId,
          participant: event.participant,
          occurredAt: event.occurredAt,
          now,
          newId: () => deps.ids.next(),
        }),
      }
    : {};

  let reserved: { lastSeq: number; version: number } | null = null;
  for (let attempt = 0; attempt < SEQ_RETRIES && !reserved; attempt++) {
    const current = await tx.conversations.findById(conversation.id, organizationId);
    if (!current) break;
    conversation = current;
    reserved = await reserveSeq(tx, current, null);
  }
  if (!reserved) {
    throw abortUseCase("CONCURRENT_UPDATE", "La conversación cambió durante la ingesta");
  }

  const messageId = deps.ids.next();
  const message: Message = {
    id: messageId,
    organizationId,
    conversationId: conversation.id,
    seq: reserved.lastSeq,
    direction: "inbound",
    authorType: "contact",
    authorMembershipId: null,
    aiRunId: null,
    contentType: tipoDeContenidoVivo(event.content),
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
    // Hora del mensaje en WhatsApp (D69): la marca del evento, nunca la hora de recepción. Así el orden y la hora del
    // último mensaje no dependen de cuándo llegó el evento (una reconexión lo retrasa).
    occurredAt,
    origin: "realtime",
    ...remitente,
  };
  await tx.messages.save(message);
  // R2 (D111): el mensaje ocupa su lugar cronológico con la misma regla que el historial (colocación compartida).
  // Solo los adaptadores sin repositorio de historial (mock en memoria, sin historial) no colocan: ahí queda el orden
  // de llegada de siempre.
  const reordered = tx.historyMessages
    ? await colocarMensajeEnOrden(tx.historyMessages, conversation.id, organizationId, message)
    : false;

  const latest = await tx.conversations.findById(conversation.id, organizationId);
  if (!latest) throw abortUseCase("NOT_FOUND", "Conversación no encontrada tras la ingesta");
  // Historial importado: no mueve la bandeja, no cuenta como no leído y nunca dispara IA.
  const historical = event.historical === true;
  // Una escritura atómica sobre la fila: la no leída se suma en la base, sin reescribir el resto (D97).
  if (!historical) {
    await tx.conversations.registrarEntrante(latest.id, organizationId, { occurredAt, now });
  }
  const routedToAi = !historical && latest.automode === "AI_ON";

  return {
    output: {
      conversationId: latest.id,
      messageId,
      isDuplicate: false,
      routedToAi,
      cursorSeq: reserved.lastSeq,
      reordered,
    },
    aiRun: routedToAi ? { conversationId: latest.id, messageId } : null,
    markProcessedId: inserted.id,
  };
}

/* ------------------------------------------------------------------ */
/*  Responder (operador o IA)                                         */
/* ------------------------------------------------------------------ */

/**
 * Ventana de 24 h de una conversación. El canal `baileys-gateway` no tiene ventana: siempre abierta.
 */
async function customerWindowOpenFor(
  conversations: Pick<TxRepos["conversations"], "channelProviderOf">,
  conversation: Conversation,
  now: Date,
): Promise<boolean> {
  const provider = await conversations.channelProviderOf(conversation.id, conversation.organizationId);
  return isCustomerWindowOpen(conversation.lastInboundAt, now, provider);
}

/**
 * Crea un mensaje saliente de texto y lo encola. La IA solo envía si la conversación está
 * en AI_ON y la versión coincide; si el operador escribió en medio, el envío de la IA se cancela.
 * Unidad de trabajo: CAS de la secuencia, mensaje y elemento de outbox se confirman juntos.
 */
export async function dispatchMessage(
  input: DispatchMessageInput,
  deps: MessagingPorts & RuntimeDeps & UowPorts,
): Promise<UseCaseResult<DispatchMessageOutput>> {
  const text = input.intent.text.trim();
  if (text === "") return err({ code: "EMPTY_BODY", message: "El mensaje está vacío" });

  return inUnitOfWork<DispatchMessageOutput>(deps, async (tx) => {
    const conversation = await tx.conversations.findById(input.conversationId, input.organizationId);
    if (!conversation) throw abortUseCase("NOT_FOUND", "Conversación no encontrada");

    const cancel = (reason: string): DispatchMessageOutput => ({
      messageId: null,
      seq: null,
      version: null,
      canceled: true,
      reason,
      modeChanged: false,
    });

    if (input.actor === "ai") {
      if (conversation.automode !== "AI_ON") return cancel("AUTOMODE_HUMAN");
      if (input.expectedVersion !== conversation.version) return cancel("VERSION_CONFLICT");
    } else if (input.expectedVersion !== null && input.expectedVersion !== conversation.version) {
      throw abortUseCase("CONCURRENT_UPDATE", "La conversación cambió; recarga antes de enviar");
    }

    if (!(await customerWindowOpenFor(tx.conversations, conversation, deps.clock.now()))) {
      if (input.actor === "ai") return cancel("WINDOW_CLOSED");
      throw abortUseCase(
        "WINDOW_CLOSED",
        "La ventana de 24 h está cerrada; solo se pueden enviar plantillas",
      );
    }

    let reserved: { lastSeq: number; version: number } | null;
    let target = conversation;
    if (input.actor === "human" && input.expectedVersion === null) {
      const retried = await reserveSeqForOperator(tx, conversation.id, input.organizationId);
      reserved = retried && { lastSeq: retried.lastSeq, version: retried.version };
      if (retried) target = retried.conversation;
    } else {
      reserved = await reserveSeq(tx, conversation, input.actor === "ai" ? "AI_ON" : null);
    }
    if (!reserved) {
      if (input.actor === "ai") return cancel("VERSION_CONFLICT");
      throw abortUseCase("CONCURRENT_UPDATE", "La conversación cambió; recarga antes de enviar");
    }

    // D-15: un envío manual con la IA activa pasa la conversación a modo humano en la misma
    // transacción. Usa el CAS de cambio de modo del repositorio sobre la versión recién reservada;
    // si falla, la transacción entera se aborta y el mensaje no se envía.
    let version = reserved.version;
    const modeChanged = input.actor === "human" && target.automode === "AI_ON";
    if (modeChanged) {
      const switched = await tx.conversations.setAutomodeIfVersion(
        target.id,
        input.organizationId,
        reserved.version,
        "HUMAN",
        HUMAN_REPLY_REASON,
      );
      if (!switched) throw abortUseCase("CONCURRENT_UPDATE", "La conversación cambió; recarga antes de enviar");
      version = switched.version;
    }

    const messageId = await queueText(tx, deps, {
      conversation: target,
      seq: reserved.lastSeq,
      text,
      authorType: input.actor,
      authorMembershipId: input.actor === "human" ? input.actorMembershipId : null,
      aiRunId: null,
    });
    return {
      messageId,
      seq: reserved.lastSeq,
      version,
      canceled: false,
      reason: null,
      modeChanged,
    };
  });
}

/* ------------------------------------------------------------------ */
/*  Borradores de IA                                                  */
/* ------------------------------------------------------------------ */

/**
 * Aprueba un borrador pendiente y lo envía. Con `editedBody` el operador corrige el texto
 * antes de aprobar; el mensaje queda como autoría humana. Unidad de trabajo: el mensaje, el
 * elemento de outbox y el cambio de estado del borrador se confirman juntos.
 */
export async function approveAiDraft(
  input: ApproveAiDraftInput,
  deps: MessagingPorts &
    RuntimeDeps & { aiDrafts: AiDraftRepository & AiDraftReads } & UowPorts,
): Promise<UseCaseResult<ApproveAiDraftOutput>> {
  return inUnitOfWork<ApproveAiDraftOutput>(deps, async (tx) => {
    const draft = await tx.aiDrafts.findById(input.draftId, input.organizationId);
    if (!draft) throw abortUseCase("NOT_FOUND", "Borrador no encontrado");
    if (!aiDraftCanTransition(draft.status as AiDraftStatus, "approved")) {
      throw abortUseCase("DRAFT_NOT_PENDING", "El borrador ya fue decidido");
    }

    const edited = input.editedBody === null ? null : input.editedBody.trim();
    const body = edited ?? draft.body.trim();
    if (body === "") throw abortUseCase("EMPTY_BODY", "El texto del borrador está vacío");

    const conversation = await tx.conversations.findById(draft.conversationId, input.organizationId);
    if (!conversation) throw abortUseCase("NOT_FOUND", "Conversación no encontrada");
    if (!(await customerWindowOpenFor(tx.conversations, conversation, deps.clock.now()))) {
      throw abortUseCase("WINDOW_CLOSED", "La ventana de 24 h está cerrada");
    }

    const retried = await reserveSeqForOperator(tx, conversation.id, input.organizationId);
    if (!retried) throw abortUseCase("CONCURRENT_UPDATE", "La conversación cambió; recarga");

    const isEdited = edited !== null && edited !== draft.body.trim();
    const messageId = await queueText(tx, deps, {
      conversation: retried.conversation,
      seq: retried.lastSeq,
      text: body,
      authorType: isEdited ? "human" : "ai",
      authorMembershipId: isEdited ? input.actorMembershipId : null,
      aiRunId: draft.aiRunId,
    });
    await tx.aiDrafts.updateStatus(draft.id, "approved", input.actorMembershipId);
    return { draftId: draft.id, messageId, edited: isEdited };
  });
}

/* ------------------------------------------------------------------ */
/*  Reintentar un envío fallido                                       */
/* ------------------------------------------------------------------ */

/**
 * "Fallido" es terminal en la máquina de estados del mensaje. Reintentar crea un mensaje
 * nuevo con el mismo texto, de modo que el historial conserva el intento fallido.
 * Unidad de trabajo: el mensaje nuevo y su envío en outbox se confirman juntos.
 */
export async function retryMessage(
  input: RetryMessageInput,
  deps: MessagingPorts & RuntimeDeps & UowPorts,
): Promise<UseCaseResult<RetryMessageOutput>> {
  return inUnitOfWork<RetryMessageOutput>(deps, async (tx) => {
    const failed = await tx.messages.findById(input.messageId, input.organizationId);
    if (!failed) throw abortUseCase("NOT_FOUND", "Mensaje no encontrado");
    if (
      failed.direction !== "outbound" ||
      failed.status !== "failed" ||
      failed.contentType !== "text" ||
      failed.body === null
    ) {
      throw abortUseCase("MESSAGE_NOT_RETRYABLE", "Solo se reintentan textos fallidos");
    }

    const conversation = await tx.conversations.findById(failed.conversationId, input.organizationId);
    if (!conversation) throw abortUseCase("NOT_FOUND", "Conversación no encontrada");
    if (!(await customerWindowOpenFor(tx.conversations, conversation, deps.clock.now()))) {
      throw abortUseCase("WINDOW_CLOSED", "La ventana de 24 h está cerrada");
    }

    const retried = await reserveSeqForOperator(tx, conversation.id, input.organizationId);
    if (!retried) throw abortUseCase("CONCURRENT_UPDATE", "La conversación cambió; recarga");

    const messageId = await queueText(tx, deps, {
      conversation: retried.conversation,
      seq: retried.lastSeq,
      text: failed.body,
      authorType: failed.authorType === "ai" ? "ai" : "human",
      authorMembershipId: failed.authorMembershipId,
      aiRunId: failed.aiRunId,
    });
    return { messageId };
  });
}

/* ------------------------------------------------------------------ */
/*  Relay del outbox                                                  */
/* ------------------------------------------------------------------ */

/** Política de reintentos y fuente de azar del relay. Por defecto, la de docs/03 (8 intentos). */
export interface RelayPolicyDeps {
  /** Si está, cada reintento programa un `outbox.kick` a la hora del reintento (B5), sin esperar al cron. */
  jobs?: JobPort;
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
  deps: MessagingPorts & UowPorts & RuntimeDeps & { channel: ChannelPort } & RelayPolicyDeps,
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
    // Lease recuperado con el mensaje en `sending`: el intento anterior murió a mitad del envío y no se sabe si
    // WhatsApp lo recibió. Nunca se reenvía solo (duplicaría el mensaje): queda como desconocido para el operador.
    if (item.leaseRecovered && message.status === "sending") {
      await deps.uow.run(async (tx) => {
        await tx.messages.updateStatus(message.id, item.organizationId, "unknown", null, { code: "LEASE_RECOVERED" });
        await avanzarUltimoMensaje(tx, item.organizationId, message);
      });
      await deps.outbox.markDone(item.id);
      summary.unknown += 1;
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
      // Sin adaptador real (modo real) no hay nada que reintentar: el fallo queda con su causa.
      const retry = result.error.code !== CHANNEL_UNAVAILABLE && shouldRetry(attempt, policy, result.error.retryable);
      if (retry) {
        const delay = backoffDelayMs(attempt, policy, random);
        const reintentoEn = new Date(now.getTime() + delay);
        await deps.outbox.markRetry(item.id, reintentoEn, result.error);
        // El kick no debe romper el relay: si el puerto falla, el cron de respaldo recoge el item.
        await deps.jobs?.emit({ id: `outbox-kick:${item.id}:${attempt}`, name: "outbox.kick", data: { itemId: item.id }, at: reintentoEn }).catch(() => undefined);
        continue;
      }
      // Fallido ya cuenta para la hora de la conversación (C8, D95): estado y hora en la misma unidad de trabajo.
      await deps.uow.run(async (tx) => {
        await tx.messages.updateStatus(message.id, item.organizationId, "failed", null, result.error);
        await avanzarUltimoMensaje(tx, item.organizationId, message);
      });
      await deps.outbox.markDead(item.id, result.error);
      summary.failed += 1;
      continue;
    }

    const providerMessageId = result.value.providerMessageId;
    if (providerMessageId === null) {
      await deps.uow.run(async (tx) => {
        await tx.messages.updateStatus(message.id, item.organizationId, "unknown", null, null);
        await avanzarUltimoMensaje(tx, item.organizationId, message);
      });
      summary.unknown += 1;
    } else {
      // Guardar el wamid y aplicar los recibos que llegaron antes (ver applyDeliveryStatus) en
      // una sola unidad de trabajo, con el mismo bloqueo que usa el webhook de estados.
      await deps.uow.run(async (tx) => {
        await tx.receipts.lockProviderMessageId(item.organizationId, providerMessageId);
        await tx.messages.updateStatus(message.id, item.organizationId, "sent", providerMessageId, null);
        await avanzarUltimoMensaje(tx, item.organizationId, message);
        await drainPendingReceipts(tx, item.organizationId, message.id, providerMessageId);
      });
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
