import type { Result } from "./ports";
import type {
  Automode,
  ConversationStatus,
  MessageDirection,
  MessageStatus,
  OutboxKind,
  OutboxStatus,
  AuthorType,
  AiDraftStatus,
} from "@agency/contracts";

export interface Conversation {
  id: string;
  organizationId: string;
  channelId: string;
  contactId: string | null;
  identityId: string | null;
  automode: Automode;
  automodeReason: string | null;
  version: number;
  lastSeq: number;
  lastMessageAt: Date | null;
  lastInboundAt: Date | null;
  assigneeMembershipId: string | null;
  status: ConversationStatus;
  unreadCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface Message {
  id: string;
  organizationId: string;
  conversationId: string;
  seq: number;
  direction: MessageDirection;
  authorType: AuthorType;
  authorMembershipId: string | null;
  aiRunId: string | null;
  contentType: string;
  body: string | null;
  content: unknown;
  status: MessageStatus;
  providerMessageId: string | null;
  clientRef: string;
  error: unknown | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  readAt: Date | null;
  createdAt: Date;
}

export interface OutboxItem {
  id: string;
  organizationId: string;
  aggregateType: string | null;
  aggregateId: string | null;
  kind: OutboxKind;
  payload: unknown;
  dedupeKey: string;
  status: OutboxStatus;
  attempts: number;
  nextAttemptAt: Date;
  claimedBy: string | null;
  claimedUntil: Date | null;
  lastError: unknown | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface InboundEvent {
  id: string;
  organizationId: string;
  channelId: string;
  providerEventId: string;
  payloadRaw: unknown;
  signatureVerified: boolean;
  receivedAt: Date;
  processedAt: Date | null;
  attempts: number;
  lastError: unknown | null;
}

export interface Contact {
  id: string;
  organizationId: string;
  displayName: string;
  phoneE164: string | null;
  email: string | null;
  tags: string[];
  stageId: string | null;
  projectId: string | null;
  segment: string;
  notesPinned: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AiRun {
  id: string;
  organizationId: string;
  conversationId: string;
  triggeringMessageId: string | null;
  stage: string;
  promptVersionId: string | null;
  modelProfileId: string | null;
  inputHash: string | null;
  input: unknown;
  output: unknown | null;
  status: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: bigint | null;
  latencyMs: number | null;
  error: unknown | null;
  createdAt: Date;
  finishedAt: Date | null;
}

export interface AiDraft {
  id: string;
  organizationId: string;
  conversationId: string;
  messageId: string | null;
  aiRunId: string | null;
  reason: string;
  body: string;
  actions: unknown;
  status: string;
  decidedByMembershipId: string | null;
  decidedAt: Date | null;
  createdAt: Date;
}

export interface ValidationFinding {
  id: string;
  organizationId: string;
  aiRunId: string;
  ruleCode: string;
  severity: string;
  detail: unknown | null;
  createdAt: Date;
}

export interface CatalogItem {
  id: string;
  organizationId: string;
  dataSourceId: string | null;
  externalId: string;
  sku: string | null;
  name: string;
  description: string | null;
  category: string | null;
  unit: string | null;
  priceMinor: bigint | null;
  currency: string | null;
  attributes: unknown;
  status: string;
  sourceUpdatedAt: Date | null;
  contentHash: string;
  updatedAt: Date;
}

export interface Project {
  id: string;
  organizationId: string;
  name: string;
  kind: string;
  status: string;
  metadata: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface PipelineStage {
  id: string;
  organizationId: string;
  name: string;
  position: number;
  kind: string;
}

export interface Secret {
  id: string;
  organizationId: string;
  name: string;
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion: number;
  fingerprint: string | null;
}

export type ConversationTransitionError = {
  code: "INVALID_TRANSITION" | "CONCURRENT_UPDATE" | "WINDOW_CLOSED" | "NOT_FOUND";
  message: string;
};

export function canTransitionAutomode(from: Automode, to: Automode): boolean {
  // AI_ON -> HUMAN (operador toma el hilo o escalado)
  // HUMAN -> AI_ON solo por acción explícita del operador (regla de negocio, no la IA)
  if (from === to) return false;
  return true;
}

export function messageCanTransition(from: MessageStatus, to: MessageStatus): boolean {
  const allowed: Record<MessageStatus, MessageStatus[]> = {
    received: [],
    queued: ["sending", "canceled"],
    sending: ["sent", "failed", "unknown"],
    sent: ["delivered", "read", "failed"],
    delivered: ["read", "failed"],
    read: ["failed"],
    failed: [],
    unknown: ["sent", "failed"],
    canceled: [],
    draft: ["queued", "canceled"],
  };
  return allowed[from]?.includes(to) ?? false;
}

export function outboxCanTransition(from: OutboxStatus, to: OutboxStatus): boolean {
  const allowed: Record<OutboxStatus, OutboxStatus[]> = {
    pending: ["claimed", "done"],
    claimed: ["done", "retry", "dead"],
    retry: ["claimed", "done", "dead"],
    done: [],
    dead: [],
  };
  return allowed[from]?.includes(to) ?? false;
}

export type ResultConversation<T> = Result<T, ConversationTransitionError>;

/* ------------------------------------------------------------------ */
/*  Ventana de atención y borradores de IA                            */
/* ------------------------------------------------------------------ */

/** Horas desde el último inbound durante las que se admite texto libre (WhatsApp Cloud API). */
export const CUSTOMER_WINDOW_HOURS = 24;

/**
 * true si el envío de texto libre está permitido. Sin inbound registrado la ventana
 * está cerrada: el canal exigiría plantilla.
 */
export function isCustomerWindowOpen(lastInboundAt: Date | null, now: Date): boolean {
  if (!lastInboundAt) return false;
  return now.getTime() - lastInboundAt.getTime() <= CUSTOMER_WINDOW_HOURS * 60 * 60 * 1000;
}

export function aiDraftCanTransition(from: AiDraftStatus, to: AiDraftStatus): boolean {
  const allowed: Record<AiDraftStatus, AiDraftStatus[]> = {
    pending: ["approved", "rejected", "superseded"],
    approved: ["sent"],
    rejected: [],
    superseded: [],
    sent: [],
  };
  return allowed[from]?.includes(to) ?? false;
}

/* ------------------------------------------------------------------ */
/*  Cotizaciones: líneas congeladas                                   */
/* ------------------------------------------------------------------ */

export type QuoteStatus = "draft" | "sent" | "accepted" | "rejected" | "expired";

/** Línea con el precio vigente en el momento de emitir. No cambia si el catálogo cambia. */
export interface QuoteLine {
  catalogItemId: string;
  sku: string | null;
  name: string;
  unit: string | null;
  quantity: number;
  unitPriceMinor: bigint;
  currency: string;
  lineTotalMinor: bigint;
}

export interface Quote {
  id: string;
  organizationId: string;
  contactId: string;
  projectId: string | null;
  status: QuoteStatus;
  currency: string;
  subtotalMinor: bigint;
  taxMinor: bigint;
  totalMinor: bigint;
  lines: QuoteLine[];
  validUntil: Date | null;
  createdByMembershipId: string | null;
  createdAt: Date;
  updatedAt: Date;
}
