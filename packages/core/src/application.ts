import type {
  Conversation,
  Message,
  OutboxItem,
  InboundEvent,
  Contact,
  AiRun,
  AiDraft,
  CatalogItem,
  Project,
  PipelineStage,
  Secret,
  Quote,
  DeliveryReceipt,
} from "./domain";
import type { PageRequest } from "./pagination";
import type { InboundEventV1, MessageStatus } from "@agency/contracts";
import type { Result, UnitOfWork } from "./ports";
import type { CrmPorts } from "./crm/ports";

/* ------------------------------------------------------------------ */
/*  Repositorios (puertos de datos)                                   */
/* ------------------------------------------------------------------ */

export interface ConversationRepository {
  findById(id: string, organizationId: string): Promise<Conversation | null>;
  /** Proveedor del canal de la conversación (p. ej. `baileys-gateway`), o null si no existe. */
  channelProviderOf(id: string, organizationId: string): Promise<string | null>;
  /**
   * Conversaciones de la organización ordenadas por `conversationSortAt` desc y luego id desc.
   * Sin `page` devuelve todas; con `page`, la página siguiente según `page.after` (keyset).
   */
  listByOrganization(organizationId: string, page?: PageRequest): Promise<Conversation[]>;
  /**
   * Bandeja de la organización: las conversaciones que se muestran, en el orden de compararBandeja (fijados primero). Oculta
   * las archivadas (H5) y las que solo tienen avisos de sistema (H1); no borra nada. Un chat sin mensajes sigue visible.
   * Sin paginación: el cursor de un orden con fijados necesitaría la hora de fijado y aún no lo usa nadie.
   */
  listBandeja(organizationId: string): Promise<Conversation[]>;
  /**
   * Estado del chat en WhatsApp (H5) y de su importación (historyState). Solo escribe los campos que llegan
   * (los ausentes no cambian). No toca version, no leídas, automode ni la hora del último mensaje.
   */
  registrarEstadoChat(
    id: string,
    organizationId: string,
    estado: { pinnedAt?: Date | null; archived?: boolean; waConversationTimestamp?: Date | null; historyState?: "pending" | "importing" | "complete" | "partial" | "paused" | "failed" },
  ): Promise<void>;
  /**
   * Conversaciones del canal con fijado (pinned_at no nulo), de cualquier estado de archivo. Lo usa la reconciliación de
   * fijados (R3): lee todas antes de escribir nada.
   */
  listPinnedByChannel(organizationId: string, channelId: string): Promise<Conversation[]>;
  findByChannelIdentity(
    channelId: string,
    identityId: string,
  ): Promise<Conversation | null>;
  /**
   * Crea la conversación, o en una existente actualiza solo lo que no compite con otras escrituras: la hora del último
   * mensaje (solo sube), el nombre del chat (solo si gana la regla DP2) y updatedAt. No escribe version, lastSeq,
   * unreadCount, automode, automodeReason, assigneeMembershipId, status ni lastInboundAt: esos cambian solo con sus
   * operaciones (CAS o atómicas, abajo). Así un objeto leído antes no puede pisarlos (D97).
   */
  save(conversation: Conversation): Promise<void>;
  /**
   * Hora del último mensaje (C8, D95, D69): lastMessageAt = max(actual, instante), solo si el instante cae en rango.
   * No lee ni reescribe la fila. Lo llaman los puntos donde un mensaje llega a un estado contable (sent, failed,
   * unknown), nunca al reservarlo.
   */
  avanzarUltimoMensaje(id: string, organizationId: string, instante: Date): Promise<void>;
  /**
   * Un mensaje del cliente ya reservado con incrementSeqAndVersion: suma una no leída, deja la conversación abierta,
   * fija la hora de la última entrada (solo sube) y la del último mensaje (solo si cae en rango, D69). Atómico: no
   * lee la fila ni toca version ni lastSeq (D97).
   */
  registrarEntrante(id: string, organizationId: string, entrante: { occurredAt: Date; now: Date }): Promise<void>;
  /**
   * Reconciliación del seq (reorderConversationHistory): fija lastSeq solo si la fila sigue en `expectedVersion`.
   * Devuelve false, sin escribir, si otra escritura cambió la conversación desde la lectura (D97).
   */
  setLastSeqIfVersion(id: string, organizationId: string, expectedVersion: number, lastSeq: number): Promise<boolean>;
  /** Asigna la conversación a un operador, o quita la asignación. No cambia version, lastSeq, no leídas ni modo. */
  setAssignee(id: string, organizationId: string, membershipId: string | null): Promise<void>;
  incrementSeqAndVersion(
    id: string,
    organizationId: string,
    expectedVersion: number | null,
    automode?: "AI_ON" | null,
  ): Promise<{ lastSeq: number; version: number } | null>;
  /**
   * CAS del cambio de modo de IA: cambia `automode` y `automodeReason` y avanza `version` solo si
   * la fila sigue en `expectedVersion`. Devuelve la nueva versión, o null si hubo conflicto
   * (versión distinta u otra organización). Una sola sentencia condicional, sin leer antes.
   */
  setAutomodeIfVersion(
    id: string,
    organizationId: string,
    expectedVersion: number,
    automode: "AI_ON" | "HUMAN",
    reason: string | null,
  ): Promise<{ version: number } | null>;
}

export interface MessageRepository {
  findById(id: string, organizationId: string): Promise<Message | null>;
  findByConversation(conversationId: string, organizationId: string): Promise<Message[]>;
  save(message: Message): Promise<void>;
  updateStatus(
    id: string,
    organizationId: string,
    status: MessageStatus,
    providerMessageId?: string | null,
    error?: unknown | null,
  ): Promise<void>;
}

/**
 * Conciliación de recibos de entrega (webhook de estado). Va separada de MessageRepository para no
 * romper los adaptadores que ya lo implementan (mismo criterio que AiDraftReads).
 */
export interface MessageReceiptRepository {
  /** Mensaje cuyo id de proveedor (wamid) coincide, dentro de la organización. */
  findByProviderMessageId(providerMessageId: string, organizationId: string): Promise<Message | null>;
  /** Escribe estado, marcas de tiempo y error del mensaje. Lo llama solo el caso de uso con la transición ya validada. */
  applyReceipt(
    id: string,
    organizationId: string,
    patch: { status: MessageStatus; deliveredAt: Date | null; readAt: Date | null; error: unknown | null },
  ): Promise<void>;
  /**
   * Serializa las escrituras de un mismo id de proveedor dentro de la unidad de trabajo actual
   * (bloqueo de transacción en Postgres; no-op en memoria). Lo toman el webhook de estados y el
   * relay al guardar el wamid, así que ninguno ve a medias al otro.
   */
  lockProviderMessageId(organizationId: string, providerMessageId: string): Promise<void>;
  /**
   * Guarda un recibo cuyo mensaje aún no tiene id de proveedor (llegó antes que el relay). Es
   * idempotente por (organización, id de proveedor, estado): un reenvío del mismo recibo no
   * duplica nada.
   */
  recordPending(organizationId: string, providerMessageId: string, receipt: PendingReceipt): Promise<void>;
  /**
   * Devuelve y borra los recibos pendientes de ese id de proveedor, ordenados por `occurredAt`.
   * Una segunda llamada devuelve lista vacía: cada recibo se aplica una sola vez.
   */
  takePending(organizationId: string, providerMessageId: string): Promise<PendingReceipt[]>;
}

/** Recibo de entrega guardado a la espera del id de proveedor del mensaje. */
export interface PendingReceipt {
  status: DeliveryReceipt;
  occurredAt: Date;
  errorCode: string | null;
}

/**
 * Operaciones de historial sobre mensajes existentes (plan §3.3). Va separado de MessageRepository
 * para no romper los adaptadores actuales (mismo criterio que MessageReceiptRepository).
 */
export interface HistoryMessageRepository {
  /** Mensaje de esa conversación con ese id de proveedor (deduplicación del historial). */
  findByProviderMessageId(
    conversationId: string,
    organizationId: string,
    providerMessageId: string,
  ): Promise<Message | null>;
  /**
   * Mensaje con ese id de WhatsApp en CUALQUIER conversación de la organización. Un mensaje puede haberse
   * guardado antes bajo otra conversación (p. ej. el mismo chat con @lid y con número): sin esta búsqueda el
   * insert choca con el índice único (canal, id de WhatsApp) y la ingesta devuelve 503 en bucle.
   */
  findInOrganizationByProviderMessageId(organizationId: string, providerMessageId: string): Promise<Message | null>;
  /** Aplica una edición o eliminación al mensaje existente. Solo los campos presentes en `patch`. */
  patch(id: string, organizationId: string, patch: HistoryMessagePatch): Promise<void>;
  /**
   * Mensajes de la conversación cuyo instante de orden (occurredAt, o createdAt) es >= `instante`, con su seq. Solo la
   * cola: la ingesta la usa para colocar un mensaje antiguo sin leer todo el chat. Incluye el propio mensaje si ya
   * está guardado; quien llama lo filtra por su clave.
   */
  listFromInstant(
    conversationId: string,
    organizationId: string,
    instante: Date,
  ): Promise<Array<Pick<Message, "id" | "seq" | "occurredAt" | "createdAt" | "providerMessageId">>>;
  /**
   * Claves de orden de TODOS los mensajes de la conversación, por seq: id, seq, instante de orden y id de proveedor.
   * No trae el contenido. El cierre de lote reconstruye el orden con estas claves; leer el chat completo con su
   * contenido (findByConversation) en cada lote dejaba en memoria el chat entero y, con chats de miles de mensajes,
   * picos de varios GB.
   */
  listOrderKeys(
    conversationId: string,
    organizationId: string,
  ): Promise<Array<Pick<Message, "id" | "seq" | "occurredAt" | "createdAt" | "providerMessageId">>>;
  /** Reasigna `seq` a los mensajes de la conversación (reconstrucción de orden, ver orderHistoryMessages). */
  assignSeqs(
    conversationId: string,
    organizationId: string,
    assignments: Array<{ id: string; seq: number }>,
  ): Promise<void>;
  /**
   * Fija `occurred_at` (hora del mensaje en WhatsApp) de mensajes de la conversación que no la tienen (reparación H2).
   * Solo escribe esa columna; no toca seq ni la hora del último mensaje (eso lo hace la etapa después).
   */
  fijarOccurredAt(
    conversationId: string,
    organizationId: string,
    asignaciones: ReadonlyArray<{ id: string; occurredAt: Date }>,
  ): Promise<void>;
  /**
   * Etapa (g) de la pasada (§3.7): recalcula conversations.last_message_at de la conversación a partir de sus
   * mensajes contables. Idempotente, y no escribe nada más. Se llama dentro de la misma unidad de trabajo que el orden.
   */
  recalcularUltimoMensaje(conversationId: string, organizationId: string): Promise<void>;
}

export interface HistoryMessagePatch {
  contentType?: string;
  body?: string | null;
  content?: unknown;
  editedAt?: Date | null;
  deletedAt?: Date | null;
}

/**
 * Item reclamado por el relay. `leaseRecovered` es true cuando el reclamo toma un lease que venció
 * (el worker anterior murió o se quedó colgado): el intento anterior pudo llegar o no a WhatsApp.
 */
export type ClaimedOutboxItem = OutboxItem & { leaseRecovered: boolean };

export interface OutboxRepository {
  claimPending(
    limit: number,
    claimedBy: string,
    ttlSeconds: number,
  ): Promise<ClaimedOutboxItem[]>;
  markDone(id: string): Promise<void>;
  markRetry(id: string, nextAttemptAt: Date, error?: unknown | null): Promise<void>;
  markDead(id: string, error?: unknown | null): Promise<void>;
  insert(item: Omit<OutboxItem, "id" | "createdAt" | "updatedAt">): Promise<string>;
}

export interface InboundEventRepository {
  insertIdempotent(
    event: Omit<InboundEvent, "id" | "receivedAt" | "attempts" | "lastError">,
  ): Promise<{ inserted: boolean; id: string }>;
  markProcessed(id: string): Promise<void>;
  findUnprocessed(olderThanMinutes: number): Promise<InboundEvent[]>;
  /**
   * Hora del mensaje en WhatsApp (`occurredAt` del evento entrante guardado) por id de evento del proveedor. Solo los
   * ids que tienen una marca válida aparecen en el mapa. Lo usa la reparación del orden para rellenar mensajes en vivo
   * que se guardaron sin su hora (H2).
   */
  marcasDeOcurrencia(organizationId: string, providerEventIds: readonly string[]): Promise<Map<string, Date>>;
}

export interface ContactRepository {
  findById(id: string, organizationId: string): Promise<Contact | null>;
  /** Contacto de la organización con ese teléfono E.164. La base lo guarda único (contacts_org_phone_unique). */
  findByPhoneE164(phoneE164: string, organizationId: string): Promise<Contact | null>;
  upsert(contact: Contact): Promise<void>;
}

/**
 * Identidades externas alternativas de un contacto en un canal (tabla contact_identities). Se usa
 * para guardar el @lid de un contacto cuyo mensaje llegó con el número ya conocido.
 */
export interface ContactIdentityRepository {
  /** Guarda la identidad si no existe ya en el canal (idempotente, sin cambiar el contacto existente). */
  saveAlias(input: {
    organizationId: string;
    contactId: string;
    channelId: string;
    externalId: string;
    seenAt: Date;
  }): Promise<void>;
  /**
   * Contacto al que ya pertenece un id externo (p. ej. un @lid guardado como alias), o null. Permite
   * enrutar un @lid sin número en el evento al contacto que ya conoce. Opcional: los adaptadores que no
   * guardan alias lo omiten y el @lid se enruta por sí mismo.
   */
  findContactIdByExternalId?(input: {
    organizationId: string;
    channelId: string;
    externalId: string;
  }): Promise<string | null>;
}

export interface AiRunRepository {
  create(run: Omit<AiRun, "id" | "createdAt">): Promise<string>;
  finish(
    id: string,
    patch: Partial<Pick<AiRun, "output" | "status" | "error" | "finishedAt" | "latencyMs" | "inputTokens" | "outputTokens" | "costMicroUsd">>,
  ): Promise<void>;
}

export interface AiDraftRepository {
  create(draft: Omit<AiDraft, "id" | "createdAt">): Promise<string>;
  updateStatus(id: string, status: string, decidedBy?: string | null): Promise<void>;
}

/**
 * Lectura de borradores. Va separada de AiDraftRepository para no romper los adaptadores
 * que ya lo implementan; los casos de uso que deciden borradores la exigen.
 */
export interface AiDraftReads {
  findById(id: string, organizationId: string): Promise<AiDraft | null>;
  /**
   * Borradores de una conversación, del más reciente al más antiguo (createdAt desc, id desc).
   * Sin `page` devuelve todos; con `page`, keyset igual que los listados de conversaciones.
   */
  listByConversation(conversationId: string, organizationId: string, page?: PageRequest): Promise<AiDraft[]>;
}

export interface QuoteRepository {
  save(quote: Quote): Promise<void>;
  findById(id: string, organizationId: string): Promise<Quote | null>;
}

export interface CatalogRepository {
  search(
    organizationId: string,
    query: string,
    limit?: number,
  ): Promise<CatalogItem[]>;
  getById(id: string, organizationId: string): Promise<CatalogItem | null>;
  upsert(item: Omit<CatalogItem, "updatedAt">): Promise<void>;
}

export interface ProjectRepository {
  listByOrganization(organizationId: string): Promise<Project[]>;
  save(project: Project): Promise<void>;
}

export interface PipelineStageRepository {
  listByOrganization(organizationId: string): Promise<PipelineStage[]>;
}

export interface SecretRepository {
  getByName(organizationId: string, name: string): Promise<Secret | null>;
  save(secret: Omit<Secret, "id" | "createdAt">): Promise<string>;
}

/* ------------------------------------------------------------------ */
/*  Casos de uso: entradas, salidas y errores                         */
/* ------------------------------------------------------------------ */

export type UseCaseErrorCode =
  | "NOT_FOUND"
  | "SCOPE_MISMATCH"
  | "SIGNATURE_INVALID"
  | "CONCURRENT_UPDATE"
  | "INVALID_TRANSITION"
  | "WINDOW_CLOSED"
  | "NO_CONTACT"
  | "EMPTY_BODY"
  | "EMPTY_QUOTE"
  | "INVALID_QUANTITY"
  | "CATALOG_ITEM_NOT_FOUND"
  | "CATALOG_ITEM_UNAVAILABLE"
  | "PRICE_UNAVAILABLE"
  | "CURRENCY_MISMATCH"
  | "DRAFT_NOT_PENDING"
  | "MESSAGE_NOT_RETRYABLE"
  | "INVALID_INPUT";

export interface UseCaseError {
  code: UseCaseErrorCode;
  message: string;
}

export type UseCaseResult<T> = Result<T, UseCaseError>;

export interface IngestInboundInput {
  event: InboundEventV1;
  organizationId: string;
  channelId: string;
  /** El llamador (adaptador de webhook) ya verificó la firma del proveedor. */
  signatureVerified: boolean;
}

export interface IngestInboundOutput {
  /** null cuando el evento ya se había recibido (duplicado). */
  conversationId: string | null;
  messageId: string | null;
  isDuplicate: boolean;
  routedToAi: boolean;
  /**
   * Seq de cursor del evento: el último seq reservado de la conversación en la misma transacción. Es el seq con el que
   * se emite el aviso en realtime (el flujo SSE usa seq como cursor). null si el evento era duplicado.
   */
  cursorSeq: number | null;
  /**
   * true si el mensaje llegó fuera de orden y reasignó seq de mensajes ya guardados. La interfaz debe recargar el chat;
   * el aviso lo indica con el tipo `message.reordered`.
   */
  reordered: boolean;
}

export interface DispatchMessageInput {
  organizationId: string;
  conversationId: string;
  intent: { kind: "text"; text: string };
  actor: "human" | "ai";
  /** Versión que el llamador leyó. Si ya no coincide, el envío no se hace. */
  expectedVersion: number | null;
  actorMembershipId: string | null;
}

export interface DispatchMessageOutput {
  messageId: string | null;
  seq: number | null;
  version: number | null;
  canceled: boolean;
  /** Motivo de cancelación: AUTOMODE_HUMAN o VERSION_CONFLICT (solo actor ai). */
  reason: string | null;
  /** true si el envío manual pasó la conversación de IA activa a modo humano (D-15). */
  modeChanged: boolean;
}

export interface SetAutomodeInput {
  organizationId: string;
  conversationId: string;
  automode: "AI_ON" | "HUMAN";
  reason: string | null;
  actorMembershipId: string | null;
  expectedVersion: number | null;
}

export interface ApproveAiDraftInput {
  organizationId: string;
  draftId: string;
  /** Texto corregido por el operador. Si es null se aprueba el borrador tal cual. */
  editedBody: string | null;
  actorMembershipId: string | null;
}

export interface ApproveAiDraftOutput {
  draftId: string;
  messageId: string;
  edited: boolean;
}

export interface RetryMessageInput {
  organizationId: string;
  messageId: string;
  actorMembershipId: string | null;
}

export interface RetryMessageOutput {
  /** Nuevo mensaje saliente con el mismo texto. El fallido es un estado terminal. */
  messageId: string;
}

export interface ApplyDeliveryStatusInput {
  organizationId: string;
  /** Id del mensaje en el proveedor (wamid), que es el `id` del webhook de estado. */
  providerMessageId: string;
  status: DeliveryReceipt;
  occurredAt: Date;
  errorCode: string | null;
}

export interface ApplyDeliveryStatusOutput {
  /**
   * applied: el recibo cambió el estado. unchanged: recibo repetido o retrasado (no retrocede).
   * pending: no hay mensaje con ese id de proveedor todavía; el recibo queda guardado y se aplica
   * cuando el relay guarde el wamid. ignored: el mensaje no es saliente.
   * unknown_message: ya no se produce; se conserva en la unión para no romper consumidores antiguos.
   */
  outcome: "applied" | "unchanged" | "pending" | "unknown_message" | "ignored";
  messageId: string | null;
  conversationId: string | null;
  status: MessageStatus | null;
}

export interface RelayOutboxInput {
  workerId: string;
  limit: number;
}

export interface RelayOutboxOutput {
  claimed: number;
  sent: number;
  unknown: number;
  failed: number;
}

export interface CreateQuoteInput {
  organizationId: string;
  conversationId: string;
  lines: Array<{ catalogItemId: string; quantity: number }>;
  validUntil: Date | null;
  actorMembershipId: string | null;
}

export interface CreateQuoteOutput {
  quote: Quote;
}

/** Puertos que usan los casos de uso de mensajería (subconjunto de ApplicationPorts). */
export type MessagingPorts = Pick<
  ApplicationPorts,
  "conversations" | "messages" | "outbox"
>;

/**
 * Repositorios que los casos de uso multi-paso escriben dentro de una unidad de trabajo
 * (ver `UnitOfWork` en ports.ts). Cada implementación de `uow.run` les da la misma instancia
 * ligada a la transacción.
 */
export interface TxRepos {
  conversations: ConversationRepository;
  messages: MessageRepository;
  receipts: MessageReceiptRepository;
  outbox: OutboxRepository;
  inboundEvents: InboundEventRepository;
  contacts: ContactRepository;
  catalog: CatalogRepository;
  quotes: QuoteRepository;
  aiDrafts: AiDraftRepository & AiDraftReads;
  /**
   * Operaciones de historial. Opcional para que los adaptadores que aún no la implementan sigan
   * compilando; los casos de uso de historial fallan con error explícito si falta.
   */
  historyMessages?: HistoryMessageRepository;
  /**
   * Identidades alternativas (@lid). Opcional: sin él, la ingesta no guarda el alias y enruta igual.
   */
  contactIdentities?: ContactIdentityRepository;
}

/** Dependencia de unidad de trabajo para los casos de uso que escriben varias tablas. */
export interface UowPorts {
  uow: UnitOfWork<TxRepos>;
}

export interface ApplicationPorts extends CrmPorts, UowPorts {
  conversations: ConversationRepository;
  messages: MessageRepository;
  outbox: OutboxRepository;
  inboundEvents: InboundEventRepository;
  contacts: ContactRepository;
  aiRuns: AiRunRepository;
  aiDrafts: AiDraftRepository & AiDraftReads;
  catalog: CatalogRepository;
  projects: ProjectRepository;
  pipelineStages: PipelineStageRepository;
  secrets: SecretRepository;
}
