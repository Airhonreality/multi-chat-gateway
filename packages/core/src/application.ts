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
import type { InboundEventV1, MessageStatus } from "@agency/contracts";
import type { Result, UnitOfWork } from "./ports";
import type { CrmPorts } from "./crm/ports";

/* ------------------------------------------------------------------ */
/*  Repositorios (puertos de datos)                                   */
/* ------------------------------------------------------------------ */

export interface ConversationRepository {
  findById(id: string, organizationId: string): Promise<Conversation | null>;
  findByChannelIdentity(
    channelId: string,
    identityId: string,
  ): Promise<Conversation | null>;
  save(conversation: Conversation): Promise<void>;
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
}

export interface OutboxRepository {
  claimPending(
    limit: number,
    claimedBy: string,
    ttlSeconds: number,
  ): Promise<OutboxItem[]>;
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
}

export interface ContactRepository {
  findById(id: string, organizationId: string): Promise<Contact | null>;
  upsert(contact: Contact): Promise<void>;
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
   * applied: transición aplicada. unchanged: recibo repetido o retrasado (no retrocede).
   * unknown_message: no hay mensaje con ese id de proveedor. ignored: el mensaje no es saliente.
   */
  outcome: "applied" | "unchanged" | "unknown_message" | "ignored";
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
  aiDrafts: AiDraftRepository;
  catalog: CatalogRepository;
  projects: ProjectRepository;
  pipelineStages: PipelineStageRepository;
  secrets: SecretRepository;
}
