import {
  HistoryControlCommand,
  HistoryEventV2,
  type AuthorType,
  type HistoryContent,
  type HistoryProgress,
} from "@agency/contracts";
import type {
  ApplicationPorts,
  HistoryMessagePatch,
  HistoryMessageRepository,
  TxRepos,
  UowPorts,
  UseCaseErrorCode,
  UseCaseResult,
} from "../application";
import type { Clock, HistoryImportPort } from "../ports";
import { err, ok } from "../ports";
import type { Conversation, Message } from "../domain";
import { SIN_NOMBRE_CONTACTO, channelIdentityId, esNombreReal, phoneE164OfJid } from "../identity";
import { routedPhoneJidOfLid } from "./lid-route";
import { abortUseCase, inUnitOfWork, isUniqueViolation } from "./atomic";
import type { RuntimeDeps } from "./messaging";
import { carryTranscription } from "../transcription/state";
import { completeContactFromInbound, contactoDeIdentidad, marcaDe } from "./contact-completion";
import { ganaNombre, RANGO_FUENTE, type NombreGuardado } from "../pipeline/nombres";
import { asignarSeqsCronologicos, colocarEnOrden, instanteDeOrden } from "../pipeline/orden-historial";
import { tipoDeMedio } from "../pipeline/tipo-contenido";
import { avanzarUltimoMensaje } from "./ultimo-mensaje";

/* ------------------------------------------------------------------ */
/*  Historial de WhatsApp (docs/08-plan-historial-completo.md)        */
/* ------------------------------------------------------------------ */

/**
 * Autor de los mensajes salientes importados del teléfono. El plan pide `device`, pero el enum
 * `AuthorType` de contracts todavía no lo admite: hasta que contracts y la base lo acepten, se usa
 * `human` con `authorMembershipId` nulo. Cambiar solo esta constante cuando llegue el cambio.
 */
export const HISTORY_OUTBOUND_AUTHOR_TYPE: AuthorType = "device";

/** Reintentos ante una carrera por clave única, igual que la ingesta en tiempo real. */
const HISTORY_ATTEMPTS = 3;
const SEQ_RETRIES = 3;

/** Prefijo de las claves de medio: `media/<organizationId>/<sha256>` (ver MediaObjectKey). */
export function mediaKeyPrefix(organizationId: string): string {
  return `media/${organizationId}/`;
}

/* ------------------------------------------------------------------ */
/*  Ingesta de un mensaje de historial                                */
/* ------------------------------------------------------------------ */

export interface IngestHistoryEventInput {
  /** Evento sin validar (llega del gateway); se valida con HistoryEventV2 antes de usarlo. */
  event: unknown;
  organizationId: string;
  channelId: string;
  /** El llamador (adaptador HTTP del gateway) ya verificó la autenticación del gateway. */
  signatureVerified: boolean;
}

export interface IngestHistoryEventOutput {
  /** Null solo si el evento se aceptó sin crear nada (`skipped`). */
  conversationId: string | null;
  messageId: string | null;
  /** true si el mensaje ya existía (reimportación o copia en vivo). Nunca crea un duplicado. */
  isDuplicate: boolean;
  /** true si el mensaje existente cambió (edición o eliminación más recientes). */
  patched: boolean;
  /**
   * `aviso_sin_conversacion` (H1): un aviso de sistema de un chat que aún no tiene conversación. No crea la conversación
   * (un chat con solo avisos no aparece en la bandeja) y no guarda nada.
   */
  skipped?: "aviso_sin_conversacion";
}

export type HistoryIngestDeps = Pick<ApplicationPorts, "conversations" | "messages" | "contacts"> &
  RuntimeDeps &
  UowPorts;

/**
 * Ingesta idempotente de un mensaje de historial. Clave de deduplicación: (conversación del canal,
 * providerMessageId). Si el mensaje ya existe (de una carga anterior o llegado en vivo), no se crea
 * otro: solo se aplican ediciones y eliminaciones más recientes.
 *
 * Efectos colaterales que NO tiene (igual que `historical` en ingestInbound): no dispara IA, no
 * suma no leídos, no mueve `lastInboundAt`, no pasa por el outbox ni por la
 * cola de envío. `lastMessageAt` sí avanza (solo hacia arriba y en rango): es la hora del mensaje más reciente por
 * tiempo. Los salientes se guardan como `sent` con autor de dispositivo.
 *
 * Orden (R2, D111): el mensaje se coloca en su posición cronológica (occurredAt, providerMessageId) entre los del
 * chat, así que `seq` queda en orden aunque el lote llegue desordenado. `reorderConversationHistory` se mantiene
 * como red de seguridad: al cerrar el lote reconstruye el orden de cada chat tocado y es idempotente.
 */
export async function ingestHistoryEvent(
  input: IngestHistoryEventInput,
  deps: HistoryIngestDeps,
): Promise<UseCaseResult<IngestHistoryEventOutput>> {
  const parsed = HistoryEventV2.safeParse(input.event);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: `Evento de historial inválido: ${parsed.error.issues[0]?.message ?? "esquema"}`,
    });
  }
  const event = parsed.data;
  if (event.organizationId !== input.organizationId || event.channelId !== input.channelId) {
    return err({
      code: "SCOPE_MISMATCH",
      message: "El evento no pertenece a la organización o al canal indicados",
    });
  }
  if (!input.signatureVerified) {
    return err({ code: "SIGNATURE_INVALID", message: "La autenticación del gateway no está verificada" });
  }
  if (event.content.type === "media" && event.content.media.objectKey) {
    if (!event.content.media.objectKey.startsWith(mediaKeyPrefix(event.organizationId))) {
      return err({ code: "SCOPE_MISMATCH", message: "La clave del medio no pertenece a la organización" });
    }
  }

  for (let attempt = 1; ; attempt++) {
    try {
      return await inUnitOfWork(deps, (tx) => planHistoryInTx(tx, event, deps));
    } catch (error) {
      if (attempt >= HISTORY_ATTEMPTS || !isUniqueViolation(error)) throw error;
    }
  }
}

async function planHistoryInTx(
  tx: TxRepos,
  event: HistoryEventV2,
  deps: RuntimeDeps,
): Promise<IngestHistoryEventOutput> {
  const history = requireHistory(tx);
  const { organizationId, channelId } = event;
  // Un chat @lid con número conocido cae en la conversación del número (mismo criterio que la ingesta en vivo).
  const routedJid =
    (await routedPhoneJidOfLid(tx, {
      organizationId,
      channelId,
      externalId: event.chatJid,
      alternate: event.chatAlternateJid,
    })) ?? event.chatJid;
  const identityId = channelIdentityId(organizationId, routedJid);

  // Duplicado en cualquier conversación de la organización (ver findInOrganizationByProviderMessageId).
  const anywhere = await history.findInOrganizationByProviderMessageId(organizationId, event.providerMessageId);
  if (anywhere) {
    const patch = mergeHistoryPatch(anywhere, event);
    const patched = Object.keys(patch).length > 0;
    if (patched) await history.patch(anywhere.id, organizationId, patch);
    // Un duplicado también completa el nombre del contacto si era provisional (mismo criterio que la rama nueva).
    // El teléfono no se toca: el duplicado puede venir de otro chat (p. ej. el @lid de la conversación del número).
    const owner = await tx.conversations.findById(anywhere.conversationId, organizationId);
    await completeContactFromInbound(tx, organizationId, owner?.contactId ?? null, {
      phoneE164: null,
      nombre: nombreContactoDeHistorial(event),
    }, deps.clock.now());
    return { conversationId: anywhere.conversationId, messageId: anywhere.id, isDuplicate: true, patched };
  }

  let conversation = await tx.conversations.findByChannelIdentity(channelId, identityId);
  if (conversation && conversation.organizationId !== organizationId) conversation = null;
  // H1: un aviso de sistema no crea la conversación de un chat. Si el chat aún no existe, el aviso se descarta; si ya
  // existe, el aviso va a su línea de tiempo (más abajo).
  if (!conversation && event.content.type === "system") {
    return { conversationId: null, messageId: null, isDuplicate: false, patched: false, skipped: "aviso_sin_conversacion" };
  }
  if (!conversation) conversation = await createHistoryConversation(tx, event, routedJid, deps);
  // El nombre del chat llega en cada evento: solo sustituye al guardado si gana la regla de DP2 (rango, marca, texto).
  // Sin nombre real, no se toca.
  const nombreChat = nombreChatDeEvento(event);
  if (nombreChat && ganaNombre(nombreChat, nombreChatGuardado(conversation))) {
    conversation = {
      ...conversation,
      chatDisplayName: nombreChat.texto,
      chatDisplayNameRango: nombreChat.rango,
      chatDisplayNameMarca: nombreChat.marca,
    };
    await tx.conversations.save(conversation);
  }
  await saveHistoryAlias(tx, event, routedJid, conversation.contactId, deps);
  await completeContactFromInbound(tx, organizationId, conversation.contactId, {
    phoneE164: phoneE164OfJid(routedJid),
    nombre: nombreContactoDeHistorial(event),
  }, deps.clock.now());

  const existing = await history.findByProviderMessageId(conversation.id, organizationId, event.providerMessageId);
  if (existing) {
    const patch = mergeHistoryPatch(existing, event);
    const patched = Object.keys(patch).length > 0;
    if (patched) await history.patch(existing.id, organizationId, patch);
    return { conversationId: conversation.id, messageId: existing.id, isDuplicate: true, patched };
  }

  const messageId = deps.ids.next();
  const reserved = await reserveSeqForHistory(tx, conversation.id, organizationId);
  const occurredAt = new Date(event.occurredAt);
  const outbound = event.direction === "outbound";
  const mapped = mapContent(event.content);
  const message: Message = {
    id: messageId,
    organizationId,
    conversationId: conversation.id,
    seq: reserved.lastSeq,
    direction: event.direction,
    authorType: outbound ? HISTORY_OUTBOUND_AUTHOR_TYPE : "contact",
    authorMembershipId: null,
    aiRunId: null,
    contentType: mapped.contentType,
    body: mapped.body,
    content: event.content,
    status: outbound ? "sent" : "received",
    providerMessageId: event.providerMessageId,
    // Mismo criterio que la ingesta en vivo: el id del proveedor es la clave de idempotencia del mensaje.
    clientRef: event.providerMessageId,
    error: null,
    sentAt: outbound ? occurredAt : null,
    deliveredAt: null,
    readAt: null,
    // Mensajes de historial: la fecha de creación es la del mensaje original (base del orden).
    createdAt: occurredAt,
    senderDisplayName: event.senderDisplayName,
    senderJid: event.senderJid,
    quotedProviderMessageId: event.quotedProviderMessageId,
    occurredAt,
    origin: event.origin,
    editedAt: event.editedAt ? new Date(event.editedAt) : null,
    deletedAt: event.deletedAt ? new Date(event.deletedAt) : null,
  };
  await tx.messages.save(message);
  // R2 (D111): el mensaje ocupa su lugar cronológico entre los del chat, en esta misma transacción.
  await colocarMensajeEnOrden(tx, conversation.id, organizationId, message);
  // La hora del último mensaje avanza con cada mensaje contable (solo hacia arriba y en rango). Un aviso de sistema
  // (H1) va a la línea de tiempo pero no cuenta como último mensaje.
  if (message.contentType !== "system") await avanzarUltimoMensaje(tx, organizationId, message);

  return { conversationId: conversation.id, messageId, isDuplicate: false, patched: false };
}

/**
 * Coloca el mensaje nuevo en su posición de la clave de orden. Si todos los del chat son anteriores, no escribe nada
 * (es lo habitual: seq = el reservado). Si hay posteriores, se reasignan solo sus seq y el del nuevo, dentro del mismo
 * conjunto de valores (ver colocarEnOrden), así la numeración queda consecutiva y sin choques.
 */
async function colocarMensajeEnOrden(
  tx: TxRepos,
  conversationId: string,
  organizationId: string,
  message: Message,
): Promise<void> {
  const history = requireHistory(tx);
  const posteriores = await history.listFromInstant(conversationId, organizationId, instanteDeOrden(message));
  const asignaciones = colocarEnOrden(
    {
      id: message.id,
      occurredAt: message.occurredAt,
      createdAt: message.createdAt,
      providerMessageId: message.providerMessageId,
      seq: message.seq,
    },
    posteriores,
  );
  if (asignaciones.length > 0) await history.assignSeqs(conversationId, organizationId, asignaciones);
}

/** Nombre que aparece en la bandeja. Sin nombre de chat, el pushName del remitente solo vale en chats individuales entrantes (en grupos es el del participante). */
export { SIN_NOMBRE_CONTACTO };

/**
 * Nombre de chat del evento con su rango y su marca (DP2). Si el evento no trae rango, es un nombre de chat (2); si no
 * trae marca, la marca es la del mensaje. Sin nombre real, null.
 */
export function nombreChatDeEvento(
  event: Pick<HistoryEventV2, "chatDisplayName" | "chatDisplayNameRango" | "chatDisplayNameMarca" | "occurredAt">,
): NombreGuardado | null {
  const texto = event.chatDisplayName?.trim() ?? "";
  if (!esNombreReal(texto)) return null;
  return {
    texto,
    rango: event.chatDisplayNameRango ?? RANGO_FUENTE.chat,
    marca: event.chatDisplayNameMarca ?? marcaDe(event.occurredAt),
  };
}

/**
 * Nombre que el evento de historial aporta al contacto: el del chat si lo hay; si no, el pushName del remitente en un
 * chat individual entrante (notify y pushName son rango 1). Sin nombre real, null (el contacto no se toca).
 */
export function nombreContactoDeHistorial(
  event: Pick<HistoryEventV2, "chatDisplayName" | "chatDisplayNameRango" | "chatDisplayNameMarca" | "occurredAt" | "chatKind" | "direction" | "senderDisplayName">,
): NombreGuardado | null {
  const chat = nombreChatDeEvento(event);
  if (chat) return chat;
  const remitente = event.senderDisplayName?.trim() ?? "";
  if (event.chatKind === "individual" && event.direction === "inbound" && esNombreReal(remitente)) {
    return { texto: remitente, rango: RANGO_FUENTE.pushName, marca: marcaDe(event.occurredAt) };
  }
  return null;
}

/** Nombre de chat que tiene ya la conversación, con su rango y su marca (null si no tiene un nombre real). */
function nombreChatGuardado(conversation: Conversation): NombreGuardado | null {
  if (!conversation.chatDisplayName) return null;
  return {
    texto: conversation.chatDisplayName,
    rango: conversation.chatDisplayNameRango ?? null,
    marca: conversation.chatDisplayNameMarca ?? null,
  };
}

/** Guarda el @lid como identidad alternativa del contacto cuando el chat se enrutó al número. */
async function saveHistoryAlias(
  tx: TxRepos,
  event: HistoryEventV2,
  routedJid: string,
  contactId: string | null,
  deps: RuntimeDeps,
): Promise<void> {
  if (!contactId || routedJid === event.chatJid || !tx.contactIdentities) return;
  await tx.contactIdentities.saveAlias({
    organizationId: event.organizationId,
    contactId,
    channelId: event.channelId,
    externalId: event.chatJid,
    seenAt: deps.clock.now(),
  });
}

/** Crea el contacto y la conversación de un chat que aún no existe. Los grupos usan el chat como contacto. */
async function createHistoryConversation(
  tx: TxRepos,
  event: HistoryEventV2,
  routedJid: string,
  deps: RuntimeDeps,
): Promise<Conversation> {
  const now = deps.clock.now();
  // Un contacto que ya es de este teléfono o de este @lid (unidad 2g, mismo criterio que en vivo) se reutiliza: no se crea otra fila.
  const existente = await contactoDeIdentidad(tx, {
    organizationId: event.organizationId,
    channelId: event.channelId,
    jid: event.chatJid,
    phoneE164: phoneE164OfJid(routedJid),
  });
  const contactId = existente ?? deps.ids.next();
  const isGroup = event.chatKind === "group";
  const nombreContacto = nombreContactoDeHistorial(event);
  const nombreChat = nombreChatDeEvento(event);
  if (!existente) {
    await tx.contacts.upsert({
      id: contactId,
      organizationId: event.organizationId,
      displayName: nombreContacto?.texto ?? SIN_NOMBRE_CONTACTO,
      displayNameRango: nombreContacto?.rango ?? null,
      displayNameMarca: nombreContacto?.marca ?? null,
      // El teléfono lo fija completeContactFromInbound (comprueba unicidad), igual que en vivo.
      phoneE164: null,
      email: null,
      tags: [],
      stageId: null,
      projectId: null,
      // Los grupos no son leads: el segmento de contacto (enum contact_segment) no tiene valor de grupo.
      // El tipo de chat queda en la conversación (chatKind).
      segment: isGroup ? "other" : "lead",
      notesPinned: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  const conversation: Conversation = {
    id: deps.ids.next(),
    organizationId: event.organizationId,
    channelId: event.channelId,
    contactId,
    identityId: channelIdentityId(event.organizationId, routedJid),
    automode: "HUMAN",
    automodeReason: null,
    version: 0,
    lastSeq: 0,
    lastMessageAt: null,
    lastInboundAt: null,
    assigneeMembershipId: null,
    status: "open",
    unreadCount: 0,
    chatKind: event.chatKind,
    chatJid: routedJid,
    chatDisplayName: nombreChat?.texto ?? null,
    chatDisplayNameRango: nombreChat?.rango ?? null,
    chatDisplayNameMarca: nombreChat?.marca ?? null,
    createdAt: now,
    updatedAt: now,
  };
  await tx.conversations.save(conversation);
  return conversation;
}

/**
 * Cambios que aplica un historial sobre un mensaje ya existente. Reglas:
 * - La eliminación es terminal: una copia posterior sin `deletedAt` no la deshace.
 * - Una edición reemplaza el contenido solo si es más reciente que la última edición guardada.
 * - Un medio pendiente (sin objeto ni motivo) se completa con la versión resuelta del mismo mensaje. Un medio
 *   resuelto no vuelve a pendiente con una copia posterior.
 * - Un motivo genérico de no disponible (error_descarga, no_disponible) se sustituye por la versión posterior con
 *   un motivo más preciso o con el objeto. Un motivo preciso guardado no se cambia por uno genérico.
 * - Una copia idéntica no produce cambios (reimportar es un no-op).
 */
function mergeHistoryPatch(existing: Message, event: HistoryEventV2): HistoryMessagePatch {
  const patch: HistoryMessagePatch = {};
  const storedEdit = existing.editedAt ?? null;
  const incomingEdit = event.editedAt ? new Date(event.editedAt) : null;

  if (incomingEdit && (!storedEdit || incomingEdit.getTime() > storedEdit.getTime())) {
    const mapped = mapContent(event.content);
    patch.content = carryTranscription(event.content, existing.content);
    patch.contentType = mapped.contentType;
    patch.body = mapped.body;
    patch.editedAt = incomingEdit;
  }
  if (!existing.deletedAt && event.deletedAt) {
    patch.deletedAt = new Date(event.deletedAt);
  }
  // El gateway publica primero el medio sin descargar y después la versión resuelta (misma clave del proveedor).
  if (patch.content === undefined && medioSustituible(existing.content, event.content)) {
    const mapped = mapContent(event.content);
    patch.content = event.content;
    patch.contentType = mapped.contentType;
    patch.body = mapped.body;
  }
  return patch;
}

type MedioDeHistorial = Extract<HistoryContent, { type: "media" }>;

/**
 * Medio con la forma del historial ({ type: "media", media: {...} }). Un mensaje que llegó en vivo también tiene
 * type "media", pero su contenido es { type, kind, mediaRef, caption} y no tiene `media`: no es un medio del historial
 * y no se puede sustituir ni completar con una copia del historial.
 */
function esMedio(content: unknown): content is MedioDeHistorial {
  if (typeof content !== "object" || content === null) return false;
  const c = content as { type?: unknown; media?: unknown };
  return c.type === "media" && typeof c.media === "object" && c.media !== null;
}

/** Medio guardado sin objeto y sin motivo: el gateway lo publicó antes de descargarlo. */
function medioPendiente(stored: unknown): boolean {
  if (!esMedio(stored)) return false;
  return (stored.media.objectKey ?? null) === null && (stored.media.unavailableReason ?? null) === null;
}

/** Medio con objeto guardado o con el motivo por el que no se pudo obtener. */
function medioResuelto(content: HistoryContent): boolean {
  if (content.type !== "media") return false;
  return content.media.objectKey !== null || content.media.unavailableReason !== null;
}

/** Motivos genéricos de no disponible: el gateway los usa cuando no sabe la causa concreta. */
const MOTIVOS_GENERICOS: ReadonlySet<string> = new Set(["error_descarga", "no_disponible"]);

/**
 * Si la copia posterior sustituye al medio guardado: un pendiente se completa con cualquier versión resuelta; un
 * motivo genérico se sustituye por el objeto o por un motivo concreto. Un objeto guardado y un motivo concreto no cambian.
 */
function medioSustituible(stored: unknown, incoming: HistoryContent): boolean {
  if (!esMedio(stored) || incoming.type !== "media") return false;
  if ((stored.media.objectKey ?? null) !== null) return false;
  if (medioPendiente(stored)) return medioResuelto(incoming);
  const motivo = stored.media.unavailableReason ?? null;
  if (motivo === null || !MOTIVOS_GENERICOS.has(motivo)) return false;
  if (incoming.media.objectKey !== null) return true;
  const motivoNuevo = incoming.media.unavailableReason;
  return motivoNuevo !== null && !MOTIVOS_GENERICOS.has(motivoNuevo);
}

/** Tipo de contenido guardado y texto de búsqueda/previsualización para cada variante del historial. */
function mapContent(content: HistoryContent): { contentType: string; body: string | null } {
  switch (content.type) {
    case "text":
      return { contentType: "text", body: content.text };
    case "media":
      return {
        contentType: tipoDeMedio(content.media.kind),
        body: content.media.caption,
      };
    case "location":
      return { contentType: "location", body: content.label };
    case "contact":
      return { contentType: "contact", body: content.displayName };
    case "poll":
      return { contentType: "poll", body: content.question };
    case "system":
      return { contentType: "system", body: content.text };
    case "unsupported":
      return { contentType: "unsupported", body: null };
  }
}

/** Reserva el siguiente seq. Avanza la versión (CAS) como la ingesta en vivo; reintenta si otra escritura ganó. */
async function reserveSeqForHistory(
  tx: TxRepos,
  conversationId: string,
  organizationId: string,
): Promise<{ lastSeq: number; version: number }> {
  for (let attempt = 0; attempt < SEQ_RETRIES; attempt++) {
    const current = await tx.conversations.findById(conversationId, organizationId);
    if (!current) throw abortUseCase("NOT_FOUND", "Conversación no encontrada durante la importación");
    const reserved = await tx.conversations.incrementSeqAndVersion(
      current.id,
      organizationId,
      current.version,
      null,
    );
    if (reserved) return reserved;
  }
  throw abortUseCase("CONCURRENT_UPDATE", "La conversación cambió durante la importación de historial");
}

/**
 * Un adaptador sin `historyMessages` es un error de cableado, no de negocio: se lanza como error
 * técnico (no como BusinessAbort) para no contaminar el catálogo de códigos de negocio.
 */
export function requireHistory(tx: TxRepos): HistoryMessageRepository {
  if (!tx.historyMessages) {
    throw new Error("El adaptador no implementa el repositorio de historial (historyMessages)");
  }
  return tx.historyMessages;
}

/* ------------------------------------------------------------------ */
/*  Orden de los mensajes de historial                                */
/* ------------------------------------------------------------------ */

export interface OrderableMessage {
  id: string;
  /** Momento original del mensaje en WhatsApp (para mensajes de historial es `createdAt`). */
  occurredAt: Date;
  providerMessageId: string | null;
}

/**
 * Orden canónico de una conversación: la clave de orden de pipeline/orden-historial (instante, providerMessageId, id).
 * Reejecutar da la misma numeración. Devuelve `seq` 1..N. Función pura: no toca repositorios.
 *
 * Limitación conocida: WhatsApp fecha los mensajes al segundo; dentro del mismo segundo el orden
 * lo decide el id de proveedor, que es estable pero no necesariamente el de la app del teléfono.
 */
export function orderHistoryMessages(messages: readonly OrderableMessage[]): Array<{ id: string; seq: number }> {
  return asignarSeqsCronologicos(
    messages.map((m) => ({ id: m.id, occurredAt: m.occurredAt, createdAt: m.occurredAt, providerMessageId: m.providerMessageId })),
  );
}

export interface ReorderConversationHistoryInput {
  organizationId: string;
  conversationId: string;
}

export interface ReorderConversationHistoryOutput {
  messageCount: number;
  /** Mensajes cuyo seq cambió. Reejecutar sin cambios devuelve 0. */
  reassigned: number;
}

/**
 * Reconstruye el `seq` de todos los mensajes de una conversación en orden cronológico
 * (plan §3.3, decisión recomendada). Llamarlo al cerrar un lote o un chat. Es idempotente: si el
 * orden ya es el correcto no escribe nada. La reasignación y la actualización de la conversación van
 * en la misma unidad de trabajo. Cierra también la etapa (g) de la conversación: la hora del último
 * mensaje (§3.7). La llama cerrarLoteHistorial, una vez por chat del lote (D97).
 */
export async function reorderConversationHistory(
  input: ReorderConversationHistoryInput,
  deps: UowPorts,
): Promise<UseCaseResult<ReorderConversationHistoryOutput>> {
  return inUnitOfWork(deps, async (tx) => {
    const history = requireHistory(tx);
    const { organizationId, conversationId } = input;
    const conversation = await tx.conversations.findById(conversationId, organizationId);
    if (!conversation) throw abortUseCase("NOT_FOUND", "Conversación no encontrada");

    // Solo las claves de orden (sin contenido): el cierre de lote no debe cargar el chat completo en cada lote.
    const messages = await history.listOrderKeys(conversationId, organizationId);
    const currentSeq = new Map(messages.map((m) => [m.id, m.seq]));
    // Clave de orden (R2): el instante del mensaje (occurredAt, o createdAt si no lo tiene), no la hora de recepción.
    const assignments = orderHistoryMessages(
      messages.map((m) => ({ id: m.id, occurredAt: instanteDeOrden(m), providerMessageId: m.providerMessageId })),
    );
    const changed = assignments.filter((a) => currentSeq.get(a.id) !== a.seq);
    if (changed.length > 0) await history.assignSeqs(conversationId, organizationId, changed);

    // La conversación no puede haber cambiado mientras se reordenaba (CAS sobre la versión leída).
    const latest = await tx.conversations.findById(conversationId, organizationId);
    if (!latest || latest.version !== conversation.version) {
      throw abortUseCase("CONCURRENT_UPDATE", "La conversación cambió durante la reconstrucción del orden");
    }
    // Reconciliación del seq con CAS sobre la versión leída: si otra escritura se intercaló, no se pisa (D97).
    if (latest.lastSeq !== messages.length) {
      const fijado = await tx.conversations.setLastSeqIfVersion(
        conversationId,
        organizationId,
        conversation.version,
        messages.length,
      );
      if (!fijado) throw abortUseCase("CONCURRENT_UPDATE", "La conversación cambió durante la reconstrucción del orden");
    }
    // Etapa (g) (§3.7): la hora del último mensaje se recalcula con el orden ya fijado, en esta misma unidad.
    await history.recalcularUltimoMensaje(conversationId, organizationId);
    return { messageCount: messages.length, reassigned: changed.length };
  });
}

export interface CerrarLoteHistorialInput {
  organizationId: string;
  /** Conversaciones que tocó el lote. Pueden repetirse: cada chat se cierra una sola vez. */
  conversationIds: readonly string[];
}

/** Código de un chat fallido: el de negocio (UseCaseError.code), o UNEXPECTED si el cierre lanzó una excepción técnica. */
export type CodigoCierreChat = UseCaseErrorCode | "UNEXPECTED";

export interface FalloCierreChat {
  conversationId: string;
  code: CodigoCierreChat;
}

export interface CerrarLoteHistorialOutput {
  /** Chats distintos del lote. */
  chats: number;
  /** Mensajes reasignados en total. Cero si el lote ya estaba cerrado. */
  reassigned: number;
  /** Chats cuyo cierre falló. Es la longitud de `fallos`. El siguiente cierre de ese chat lo reintenta (reorderConversationHistory es idempotente). */
  fallidos: number;
  /** Detalle de cada chat fallido: chat y código, nunca el texto de la excepción. */
  fallos: FalloCierreChat[];
}

/**
 * Cierre de un lote de historial (etapa g, D97). Llama a reorderConversationHistory una vez por cada chat distinto
 * del lote. Un chat que falla (de negocio o por excepción) no corta el cierre del resto: se cuenta en `fallidos` y
 * se detalla en `fallos`. El resultado es siempre ok. Repetir el cierre del mismo lote no cambia nada. Lo llama la
 * ruta de lotes de historial (apps/web/src/app/api/gateway/events) tras ingerir.
 */
export async function cerrarLoteHistorial(
  input: CerrarLoteHistorialInput,
  deps: UowPorts,
  reordenar: typeof reorderConversationHistory = reorderConversationHistory,
): Promise<UseCaseResult<CerrarLoteHistorialOutput>> {
  const chats = [...new Set(input.conversationIds)];
  let reassigned = 0;
  const fallos: FalloCierreChat[] = [];
  for (const conversationId of chats) {
    try {
      const resultado = await reordenar({ organizationId: input.organizationId, conversationId }, deps);
      if (resultado.ok) reassigned += resultado.value.reassigned;
      else fallos.push({ conversationId, code: resultado.error.code });
    } catch {
      // Un fallo técnico de un chat (base, red) no corta el cierre del resto: ese chat se reintenta en su próximo cierre.
      fallos.push({ conversationId, code: "UNEXPECTED" });
    }
  }
  return { ok: true, value: { chats: chats.length, reassigned, fallidos: fallos.length, fallos } };
}

/* ------------------------------------------------------------------ */
/*  Progreso y control de la importación                              */
/* ------------------------------------------------------------------ */

export interface HistoryChannelInput {
  organizationId: string;
  channelId: string;
}

export interface GetHistoryProgressDeps {
  historyImport: HistoryImportPort;
}

/** Progreso reportado por el gateway del canal, o null si aún no hay ninguno. */
export async function getHistoryProgress(
  input: HistoryChannelInput,
  deps: GetHistoryProgressDeps,
): Promise<UseCaseResult<HistoryProgress | null>> {
  return ok(await deps.historyImport.readProgress(input.organizationId, input.channelId));
}

export interface ApplyHistoryControlInput extends HistoryChannelInput {
  /** Orden sin validar: `pause`, `resume` o `retry_failed`. */
  command: unknown;
}

export interface ApplyHistoryControlDeps {
  historyImport: HistoryImportPort;
  clock: Clock;
}

/** Encola una orden del operador para el gateway. El gateway la aplica en su siguiente sondeo. */
export async function applyHistoryControl(
  input: ApplyHistoryControlInput,
  deps: ApplyHistoryControlDeps,
): Promise<UseCaseResult<{ action: HistoryControlCommand["action"] }>> {
  const parsed = HistoryControlCommand.safeParse(input.command);
  if (!parsed.success) {
    return err({ code: "INVALID_INPUT", message: "Orden de control de historial no válida" });
  }
  await deps.historyImport.enqueueControl(
    input.organizationId,
    input.channelId,
    parsed.data,
    deps.clock.now(),
  );
  return ok({ action: parsed.data.action });
}
