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
  /**
   * Tipo de chat del proveedor. Opcional para no romper las conversaciones previas: ausente = individual.
   * Los grupos (`group`) se identifican por su jid de grupo, igual que los individuales por su jid.
   */
  chatKind?: "individual" | "group";
  /** Jid del chat del proveedor (historial). Opcional: las conversaciones en vivo lo tienen en la identidad. */
  chatJid?: string | null;
  /** Nombre del chat que trae el proveedor (historial). Se rellena cuando llega; nunca se borra con un evento sin nombre. */
  chatDisplayName?: string | null;
  /** Rango (DP2) y marca del nombre de chat guardado. Opcionales: los nombres anteriores a la unidad 2b no los tienen (cuentan como 0). */
  chatDisplayNameRango?: number | null;
  chatDisplayNameMarca?: number | null;
  /** Hora en que WhatsApp fijó el chat (H5). Null o ausente = no fijado (o no se conoce). Fijados, primero en la bandeja. */
  pinnedAt?: Date | null;
  /** Archivado en WhatsApp (H5). Ausente = no archivado. Un archivado no aparece en la bandeja principal. */
  archived?: boolean;
  /** Última actividad del chat según WhatsApp (H5). Solo informativa: no es la hora del último mensaje guardado. */
  waConversationTimestamp?: Date | null;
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
  /** Nombre del remitente en grupos (historial, y en vivo desde la unidad 2f: el participante resuelto por DP2). Opcional. */
  senderDisplayName?: string | null;
  /** Remitente (jid) de un grupo: historial, y en vivo desde la unidad 2f. Y cita del proveedor en el historial. Opcional. */
  senderJid?: string | null;
  quotedProviderMessageId?: string | null;
  /** Fecha original del mensaje en WhatsApp (null en tiempo real). */
  occurredAt?: Date | null;
  /** Origen: carga de historial o llegada en vivo. Por defecto realtime. */
  origin?: "history" | "realtime";
  /** Historial: marca de edición y de eliminación (plan §4). Opcionales para mensajes previos. */
  editedAt?: Date | null;
  deletedAt?: Date | null;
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
  /** Operador responsable del contacto (CRM). Opcional: los contactos previos no lo tienen. */
  ownerMembershipId?: string | null;
  /** Rango (DP2) y marca del nombre guardado. Opcionales: los nombres anteriores a la unidad 2b no los tienen (cuentan como 0). */
  displayNameRango?: number | null;
  displayNameMarca?: number | null;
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
  /** Contacto al que pertenece el proyecto (CRM). */
  contactId?: string | null;
  /** Etapa del proyecto en el pipeline (CRM). */
  stageId?: string | null;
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

/** Estados de entrega que notifica el proveedor en sus webhooks de estado (docs/03, 7.2). */
export type DeliveryReceipt = "sent" | "delivered" | "read" | "failed";

/**
 * Avance de un recibo de entrega sobre el estado actual del mensaje saliente. Devuelve el nuevo
 * estado, o null si el recibo no debe aplicarse. Reglas:
 * - Un recibo repetido (mismo estado) no aplica: no se duplica nada.
 * - Nunca retrocede: read no pasa a delivered ni a sent; sent no pasa a delivered tras delivered.
 * - Solo transiciones de la tabla `messageCanTransition`.
 * - `failed` aplica mientras el mensaje no esté entregado; un fallo llegado después de
 *   delivered/read se ignora (el destinatario ya lo recibió).
 */
export function nextDeliveryStatus(current: MessageStatus, incoming: DeliveryReceipt): MessageStatus | null {
  if (current === incoming) return null;
  if (incoming === "failed") {
    if (current === "delivered" || current === "read") return null;
    return messageCanTransition(current, "failed") ? "failed" : null;
  }
  return messageCanTransition(current, incoming) ? incoming : null;
}

/**
 * Clave de orden de la bandeja (D111, H5): la hora de actividad de WhatsApp si la hay; si no, el último mensaje; si no
 * hay ninguno, la creación. Espejo de claveOrdenConversacion (packages/db/src/repositories.ts): deben cambiar juntas.
 */
export function conversationSortAt(
  c: Pick<Conversation, "lastMessageAt" | "createdAt"> & Partial<Pick<Conversation, "waConversationTimestamp">>,
): Date {
  return c.waConversationTimestamp ?? c.lastMessageAt ?? c.createdAt;
}

/**
 * Orden de la bandeja (D111, D122, H5): los chats fijados primero (hora de fijado desc), después la clave de actividad
 * (conversationSortAt desc) y, a igualdad, id desc. La consulta de la base (listBandeja) cumple la misma regla.
 */
export function compararBandeja(
  a: Pick<Conversation, "id" | "lastMessageAt" | "createdAt" | "pinnedAt"> & Partial<Pick<Conversation, "waConversationTimestamp">>,
  b: Pick<Conversation, "id" | "lastMessageAt" | "createdAt" | "pinnedAt"> & Partial<Pick<Conversation, "waConversationTimestamp">>,
): number {
  const fijadoA = a.pinnedAt ? a.pinnedAt.getTime() : null;
  const fijadoB = b.pinnedAt ? b.pinnedAt.getTime() : null;
  if (fijadoA !== null || fijadoB !== null) {
    if (fijadoA === null) return 1;
    if (fijadoB === null) return -1;
    if (fijadoA !== fijadoB) return fijadoB - fijadoA;
  }
  const porActividad = conversationSortAt(b).getTime() - conversationSortAt(a).getTime();
  if (porActividad !== 0) return porActividad;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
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
 * Las conversaciones del canal `baileys-gateway` no tienen ventana de 24 h: siempre están abiertas.
 * `provider` es el proveedor del canal de la conversación (null si no se conoce).
 */
export function isCustomerWindowOpen(lastInboundAt: Date | null, now: Date, provider: string | null = null): boolean {
  if (provider === "baileys-gateway") return true;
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

/* ------------------------------------------------------------------ */
/*  CRM comercial: pipeline, segmentos, notas, etiquetas, auditoría   */
/* ------------------------------------------------------------------ */

export const PIPELINE_STAGE_KINDS = [
  "lead",
  "quote",
  "in_production",
  "delivered",
  "closed_won",
  "closed_lost",
] as const;
export type PipelineStageKind = (typeof PIPELINE_STAGE_KINDS)[number];

export const CONTACT_SEGMENTS = ["lead", "in_progress", "after_sale", "supplier", "other"] as const;
export type ContactSegment = (typeof CONTACT_SEGMENTS)[number];

/**
 * Máquina de estados del pipeline, por tipo de etapa. Una organización define sus etapas con
 * nombre propio; el tipo (`kind`) es lo que gobierna las transiciones. `null` = contacto sin etapa.
 * Sin etapa solo se entra en `lead`. `closed_won` es terminal. `closed_lost` se puede reabrir.
 */
const STAGE_TRANSITIONS: Record<PipelineStageKind | "none", readonly PipelineStageKind[]> = {
  none: ["lead"],
  lead: ["quote", "closed_lost"],
  quote: ["lead", "in_production", "closed_lost"],
  in_production: ["quote", "delivered", "closed_lost"],
  delivered: ["in_production", "closed_won"],
  closed_won: [],
  closed_lost: ["lead"],
};

export function canTransitionStage(from: PipelineStageKind | null, to: PipelineStageKind): boolean {
  return STAGE_TRANSITIONS[from ?? "none"].includes(to);
}

/** Tipos de etapa a los que se puede pasar desde `from` (para mostrar opciones válidas). */
export function allowedStageTargets(from: PipelineStageKind | null): readonly PipelineStageKind[] {
  return STAGE_TRANSITIONS[from ?? "none"];
}

/**
 * Segmento de la bandeja derivado de la etapa. `supplier` es una clasificación manual y no
 * cambia al mover de etapa.
 */
export function segmentForStageKind(kind: PipelineStageKind, current: ContactSegment): ContactSegment {
  if (current === "supplier") return current;
  switch (kind) {
    case "lead":
      return "lead";
    case "quote":
    case "in_production":
      return "in_progress";
    case "delivered":
    case "closed_won":
      return "after_sale";
    case "closed_lost":
      return "other";
  }
}

export interface Note {
  id: string;
  organizationId: string;
  contactId: string;
  conversationId: string | null;
  authorMembershipId: string | null;
  body: string;
  createdAt: Date;
}

/** Registro de auditoría de un cambio de negocio. `before`/`after` guardan el estado de-a. */
export interface AuditEntry {
  id: string;
  organizationId: string;
  actorType: "user" | "system" | "ai" | "channel";
  actorId: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  before: unknown | null;
  after: unknown | null;
  correlationId: string | null;
  occurredAt: Date;
}

/**
 * Filtro guardado de un segmento. Cada criterio presente debe cumplirse; un criterio vacío o
 * ausente no restringe. Las etiquetas se comparan normalizadas (ver `normalizeTag`).
 */
export interface SegmentFilter {
  /** El contacto está en una etapa de alguno de estos tipos. */
  stageKinds?: PipelineStageKind[];
  /** El contacto tiene todas estas etiquetas. */
  tagsAll?: string[];
  /** Segmento de bandeja del contacto. */
  segments?: ContactSegment[];
  /** Operador responsable del contacto. */
  ownerMembershipId?: string;
}

export interface Segment {
  id: string;
  organizationId: string;
  name: string;
  filter: SegmentFilter;
  /** Último recuento calculado al cambiar datos (o al listar). */
  memberCount: number;
  computedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Resultado de búsqueda global de contactos. */
export interface ContactSearchHit {
  contactId: string;
  displayName: string;
  phoneE164: string | null;
  segment: ContactSegment;
  stageId: string | null;
  stageName: string | null;
  stageKind: PipelineStageKind | null;
  /** 3 coincidencia exacta del nombre, 2 prefijo del nombre, 1 otra coincidencia. */
  score: number;
}

/** Forma normalizada de una etiqueta: minúsculas, espacios colapsados. */
export function normalizeTag(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Forma normalizada de un texto de búsqueda (misma regla que las etiquetas). */
export function normalizeSearchText(raw: string): string {
  return normalizeTag(raw);
}

/** Datos del contacto que necesita el filtro de segmento. */
export interface SegmentSubject {
  stageKind: PipelineStageKind | null;
  tags: string[];
  segment: ContactSegment;
  ownerMembershipId: string | null;
}

/** Predicado de segmento en memoria. Debe coincidir con la consulta SQL de packages/db. */
export function matchesSegmentFilter(filter: SegmentFilter, subject: SegmentSubject): boolean {
  if (filter.stageKinds && filter.stageKinds.length > 0) {
    if (subject.stageKind === null || !filter.stageKinds.includes(subject.stageKind)) return false;
  }
  if (filter.tagsAll && filter.tagsAll.length > 0) {
    if (!filter.tagsAll.every((tag) => subject.tags.includes(tag))) return false;
  }
  if (filter.segments && filter.segments.length > 0) {
    if (!filter.segments.includes(subject.segment)) return false;
  }
  if (filter.ownerMembershipId !== undefined) {
    if (subject.ownerMembershipId !== filter.ownerMembershipId) return false;
  }
  return true;
}

/**
 * Puntuación de búsqueda global para un contacto (0 = no coincide). `query` ya viene normalizado.
 * Reglas: nombre exacto (3), nombre con prefijo (2); nombre que contiene el texto, teléfono que
 * contiene al menos 3 dígitos del texto, etiqueta exacta o nombre de etapa que contiene el texto (1).
 */
export function scoreContactMatch(
  query: string,
  subject: { displayName: string; phoneE164: string | null; tags: string[]; stageName: string | null },
): number {
  if (query === "") return 0;
  const name = subject.displayName.toLowerCase();
  if (name === query) return 3;
  if (name.startsWith(query)) return 2;
  if (name.includes(query)) return 1;
  const digits = query.replace(/\D/g, "");
  if (digits.length >= 3 && subject.phoneE164 !== null && subject.phoneE164.replace(/\D/g, "").includes(digits)) {
    return 1;
  }
  if (subject.tags.includes(query)) return 1;
  if (subject.stageName !== null && subject.stageName.toLowerCase().includes(query)) return 1;
  return 0;
}

/** Orden determinista de resultados: puntuación, nombre (orden de código) e id. */
export function compareSearchHits(
  a: { score: number; displayName: string; contactId: string },
  b: { score: number; displayName: string; contactId: string },
): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.displayName !== b.displayName) return a.displayName < b.displayName ? -1 : 1;
  return a.contactId < b.contactId ? -1 : a.contactId > b.contactId ? 1 : 0;
}
