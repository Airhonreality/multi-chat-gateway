import { z } from "zod";

/* ------------------------------------------------------------------ */
/*  Primitivos compartidos                                            */
/* ------------------------------------------------------------------ */

export const UUID = z.string().uuid();
export const ISODateTime = z.string().datetime({ offset: true });

export const ChannelProvider = z.enum([
  "cloud-api",
  "instagram-graph",
  "baileys-gateway",
  "simulated",
]);
export type ChannelProvider = z.infer<typeof ChannelProvider>;

export const MediaKind = z.enum(["image", "audio", "video", "document"]);
export type MediaKind = z.infer<typeof MediaKind>;

export const MediaRef = z.object({
  url: z.string().url().optional(),
  mimeType: z.string().optional(),
  fileSize: z.number().int().nonnegative().optional(),
});
export type MediaRef = z.infer<typeof MediaRef>;

export const Automode = z.enum(["AI_ON", "HUMAN"]);
export type Automode = z.infer<typeof Automode>;

export const MessageDirection = z.enum(["inbound", "outbound"]);
export type MessageDirection = z.infer<typeof MessageDirection>;

export const AuthorType = z.enum(["contact", "ai", "human", "system", "device"]);
export type AuthorType = z.infer<typeof AuthorType>;

export const ContentType = z.enum([
  "text",
  "image",
  "audio",
  "video",
  "document",
  "location",
  "interactive",
  "template",
  "reaction",
  "unsupported",
]);
export type ContentType = z.infer<typeof ContentType>;

export const MessageStatus = z.enum([
  "received",
  "queued",
  "sending",
  "sent",
  "delivered",
  "read",
  "failed",
  "unknown",
  "canceled",
  "draft",
]);
export type MessageStatus = z.infer<typeof MessageStatus>;

export const OutboxKind = z.enum([
  "message.send",
  "channel.typing",
  "conversation.sync",
  "ai.run.request",
]);
export type OutboxKind = z.infer<typeof OutboxKind>;

export const OutboxStatus = z.enum(["pending", "claimed", "done", "retry", "dead"]);
export type OutboxStatus = z.infer<typeof OutboxStatus>;

export const AiStage = z.enum([
  "context",
  "analyzer",
  "generator",
  "validator",
  "policy",
  "dispatch",
]);
export type AiStage = z.infer<typeof AiStage>;

export const AiRole = z.enum(["analyzer", "generator", "validator"]);
export type AiRole = z.infer<typeof AiRole>;

export const AiRunStatus = z.enum(["running", "ok", "error", "timeout", "canceled"]);
export type AiRunStatus = z.infer<typeof AiRunStatus>;

export const AiDraftStatus = z.enum(["pending", "approved", "rejected", "superseded", "sent"]);
export type AiDraftStatus = z.infer<typeof AiDraftStatus>;

export const ContactSegment = z.enum([
  "lead",
  "in_progress",
  "after_sale",
  "supplier",
  "other",
]);
export type ContactSegment = z.infer<typeof ContactSegment>;

export const ConversationStatus = z.enum(["open", "snoozed", "closed"]);
export type ConversationStatus = z.infer<typeof ConversationStatus>;

export const PipelineStageKind = z.enum([
  "lead",
  "quote",
  "in_production",
  "delivered",
  "closed_won",
  "closed_lost",
]);
export type PipelineStageKind = z.infer<typeof PipelineStageKind>;

export const ProjectKind = z.enum(["carpinteria", "fundacion", "otro"]);
export type ProjectKind = z.infer<typeof ProjectKind>;

export const ProjectStatus = z.enum(["planned", "active", "paused", "done", "cancelled"]);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

export const DataSourceKind = z.enum([
  "postgres_readonly",
  "rest_api",
  "google_sheets",
  "csv_upload",
  "document_upload",
  "webhook_push",
]);
export type DataSourceKind = z.infer<typeof DataSourceKind>;

export const DataSourceStatus = z.enum(["draft", "active", "paused", "error"]);
export type DataSourceStatus = z.infer<typeof DataSourceStatus>;

export const CatalogItemStatus = z.enum(["active", "discontinued", "draft"]);
export type CatalogItemStatus = z.infer<typeof CatalogItemStatus>;

export const MembershipRole = z.enum(["owner", "agent", "viewer"]);
export type MembershipRole = z.infer<typeof MembershipRole>;

export const MembershipStatus = z.enum(["active", "invited", "disabled"]);
export type MembershipStatus = z.infer<typeof MembershipStatus>;

export const ChannelStatus = z.enum([
  "connecting",
  "active",
  "degraded",
  "disconnected",
  "disabled",
]);
export type ChannelStatus = z.infer<typeof ChannelStatus>;

export const ApprovalMode = z.enum(["auto_send", "draft_only", "approval_required"]);
export type ApprovalMode = z.infer<typeof ApprovalMode>;

export const Severity = z.enum(["info", "warn", "block"]);
export type Severity = z.infer<typeof Severity>;

export const ValidatorVerdict = z.enum(["approve", "rewrite", "escalate"]);
export type ValidatorVerdict = z.infer<typeof ValidatorVerdict>;

/* ------------------------------------------------------------------ */
/*  Contratos de canal                                                */
/* ------------------------------------------------------------------ */

export const ChannelCapabilities = z.object({
  maxTextLength: z.number().int().positive(),
  supportsTemplates: z.boolean(),
  customerWindowHours: z.number().int().nonnegative().nullable(),
  supportsMedia: z.array(MediaKind),
  supportsTyping: z.boolean(),
  supportsReadReceipts: z.boolean(),
  deliveryGuarantee: z.enum(["provider-ack", "webhook-status", "none"]),
  idempotentSend: z.boolean(),
});
export type ChannelCapabilities = z.infer<typeof ChannelCapabilities>;

export const SendReceipt = z.object({
  providerMessageId: z.string().nullable(),
  deliveredAt: ISODateTime.nullable(),
});
export type SendReceipt = z.infer<typeof SendReceipt>;

export const SendErrorCode = z.enum([
  "WINDOW_CLOSED",
  "TEMPLATE_REQUIRED",
  "INVALID_NUMBER",
  "RATE_LIMITED",
  "TRANSIENT",
  "PERMANENT",
  "UNKNOWN",
  "UNAUTHORIZED",
]);
export type SendErrorCode = z.infer<typeof SendErrorCode>;

export const SendError = z.object({
  code: SendErrorCode,
  message: z.string(),
  retryable: z.boolean(),
  providerCode: z.string().optional(),
});
export type SendError = z.infer<typeof SendError>;

export const OutboundMessageV1 = z.object({
  schemaVersion: z.literal(1),
  conversationId: UUID,
  clientRef: UUID,
  content: z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string().max(4096) }),
    z.object({ type: z.literal("media"), kind: MediaKind, mediaRef: MediaRef, caption: z.string().nullable() }),
    z.object({ type: z.literal("template"), name: z.string(), language: z.string().length(2), params: z.array(z.string()).optional() }),
    z.object({ type: z.literal("interactive"), replyId: z.string(), title: z.string() }),
  ]),
  typingDelayMs: z.number().int().nonnegative().optional(),
  windowPolicy: z.enum(["block", "template_only", "allow"]).optional(),
});
export type OutboundMessageV1 = z.infer<typeof OutboundMessageV1>;

/**
 * Participante que escribe en un grupo (unidad 2f, D75): su JID y el nombre que el gateway resuelve para él, con su rango y
 * su marca (DP2). Sin nombre real, `displayName` es null y el rango y la marca no van: el núcleo fija el remitente con su JID.
 */
export const InboundParticipantV1 = z.object({
  jid: z.string().min(1),
  displayName: z.string().nullable(),
  /** Rango de `displayName` (DP2): 3 agenda, 2 nombre de chat, 1 pushName, 0 heredado sin rango. Ausente o null: 1 (pushName). */
  displayNameRango: z.number().int().min(0).max(3).nullable().optional(),
  /** Marca de `displayName`, en ms desde la época. Ausente o null: la marca de `occurredAt` (tiempo del mensaje). */
  displayNameMarca: z.number().int().nonnegative().nullable().optional(),
  /**
   * Teléfono del participante (@s.whatsapp.net) cuando llega con @lid y el gateway conoce su mapeo (unidad 2g, D78). Con él, su
   * fila es la de ese teléfono y su @lid queda como alias. Ausente o null: se identifica por su JID, como antes. Otro valor
   * (un @lid, un grupo, un texto) se rechaza.
   */
  alternateJid: z
    .string()
    .refine((jid) => jid.endsWith("@s.whatsapp.net"), "alternateJid debe ser un JID de teléfono (@s.whatsapp.net)")
    .nullable()
    .optional(),
});
export type InboundParticipantV1 = z.infer<typeof InboundParticipantV1>;

export const InboundEventV1 = z.object({
  schemaVersion: z.literal(1),
  organizationId: UUID,
  channelId: UUID,
  provider: ChannelProvider,
  providerEventId: z.string().min(1),
  providerMessageId: z.string().min(1).nullable(),
  externalContactId: z.string().min(1),
  /**
   * Si `externalContactId` es un @lid de WhatsApp y el proveedor conoce el número del mismo contacto,
   * su JID de teléfono (@s.whatsapp.net). El núcleo enruta el mensaje a la conversación del número y
   * guarda el @lid como identidad alternativa. Ausente o null: comportamiento anterior.
   */
  alternateContactId: z.string().min(1).nullable().optional(),
  contactDisplayName: z.string().nullable(),
  /**
   * Rango de `contactDisplayName` (DP2, unidad 2c): 3 agenda, 2 nombre de chat, 1 pushName, 0 heredado sin rango. El gateway
   * lo envía con el nombre que gana entre el pushName del mensaje y lo que ya guarda del contacto. Ausente o null: 1 (pushName).
   */
  contactDisplayNameRango: z.number().int().min(0).max(3).nullable().optional(),
  /** Marca de `contactDisplayName`, en ms desde la época. Ausente o null: la marca de `occurredAt` (tiempo del mensaje). */
  contactDisplayNameMarca: z.number().int().nonnegative().nullable().optional(),
  /** Participante del mensaje de grupo (unidad 2f, D75). Ausente en un chat individual y en un grupo sin participante. */
  participant: InboundParticipantV1.optional(),
  occurredAt: ISODateTime,
  direction: z.literal("inbound"),
  content: z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string().max(10_000) }),
    z.object({ type: z.literal("media"), kind: MediaKind, mediaRef: MediaRef, caption: z.string().nullable() }),
    z.object({ type: z.literal("location"), lat: z.number(), lng: z.number(), label: z.string().nullable() }),
    z.object({ type: z.literal("interactive"), replyId: z.string(), title: z.string() }),
    z.object({ type: z.literal("unsupported"), rawType: z.string() }),
  ]),
  /**
   * Mensaje de historial importado (no en tiempo real). El núcleo lo guarda sin disparar IA ni
   * contar como no leído.
   */
  historical: z.boolean().optional(),
  raw: z.unknown().optional(),
});
export type InboundEventV1 = z.infer<typeof InboundEventV1>;

/* ------------------------------------------------------------------ */
/*  Realtime                                                          */
/* ------------------------------------------------------------------ */

export const RealtimeEventV1 = z.object({
  v: z.literal(1),
  type: z.string().min(1),
  organizationId: UUID,
  conversationId: UUID.optional(),
  seq: z.number().int().nonnegative().optional(),
  correlationId: z.string().min(1),
  emittedAt: ISODateTime,
  payload: z.unknown(),
});
export type RealtimeEventV1 = z.infer<typeof RealtimeEventV1>;

/* ------------------------------------------------------------------ */
/*  IA — salidas estructuradas                                        */
/* ------------------------------------------------------------------ */

export const AnalyzerOutput = z.object({
  intent: z.enum([
    "greeting",
    "quote_request",
    "project_status",
    "complaint",
    "after_sale",
    "supplier",
    "other",
  ]),
  sentiment: z.enum(["positive", "neutral", "negative", "hostile"]),
  urgency: z.enum(["low", "normal", "high"]),
  language: z.string().min(2).max(2),
  entities: z.object({
    productMentions: z.array(z.string()).max(10),
    quantities: z
      .array(
        z.object({
          value: z.number(),
          unit: z.string().nullable(),
        }),
      )
      .max(10),
    dates: z.array(z.string().datetime()).max(5),
  }),
  requiresCatalog: z.boolean(),
  requiresHuman: z.boolean(),
  reasons: z.array(z.string()).max(5),
});
export type AnalyzerOutput = z.infer<typeof AnalyzerOutput>;

export const GeneratorOutput = z.object({
  replyText: z.string().min(1).max(4096),
  citations: z
    .array(
      z.object({
        kind: z.enum(["catalog", "document"]),
        refId: z.string(),
      }),
    )
    .max(10),
  actions: z
    .array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("set_stage"), stageId: UUID }),
        z.object({
          type: z.literal("request_quote"),
          items: z.array(
            z.object({
              catalogItemId: UUID,
              quantity: z.number().positive(),
            }),
          ),
        }),
        z.object({ type: z.literal("create_note"), body: z.string().max(1000) }),
        z.object({ type: z.literal("handoff"), reason: z.string() }),
      ]),
    )
    .max(3),
  confidence: z.number().min(0).max(1),
});
export type GeneratorOutput = z.infer<typeof GeneratorOutput>;

export const JudgeOutput = z.object({
  tone: z.enum(["ok", "too_casual", "too_formal", "pushy", "dismissive"]),
  overpromise: z.boolean(),
  mentionsUnverifiedFact: z.boolean(),
  verdict: ValidatorVerdict,
  feedback: z.string().max(500),
});
export type JudgeOutput = z.infer<typeof JudgeOutput>;

export const ValidationFinding = z.object({
  ruleCode: z.string(),
  severity: Severity,
  detail: z.unknown().optional(),
});
export type ValidationFinding = z.infer<typeof ValidationFinding>;

/* ------------------------------------------------------------------ */
/*  Fuentes de datos                                                  */
/* ------------------------------------------------------------------ */

export const SourceCursor = z.unknown();
export type SourceCursor = z.infer<typeof SourceCursor>;

export const SourceRecord = z.object({
  externalId: z.string().min(1),
  fields: z.record(z.string(), z.unknown()),
  sourceUpdatedAt: ISODateTime.optional(),
});
export type SourceRecord = z.infer<typeof SourceRecord>;

export const SourceSchema = z.object({
  kind: DataSourceKind,
  detectedFields: z.array(
    z.object({ name: z.string(), type: z.string(), example: z.unknown().optional() }),
  ),
});
export type SourceSchema = z.infer<typeof SourceSchema>;

export const CatalogItem = z.object({
  id: UUID,
  organizationId: UUID,
  dataSourceId: UUID.optional(),
  externalId: z.string().min(1),
  sku: z.string().optional().nullable(),
  name: z.string().min(1),
  description: z.string().optional().nullable(),
  category: z.string().optional().nullable(),
  unit: z.string().optional().nullable(),
  priceMinor: z.bigint().nullable(),
  currency: z.string().min(3).max(3).optional().nullable(),
  attributes: z.record(z.string(), z.unknown()).default({}),
  status: CatalogItemStatus,
  sourceUpdatedAt: ISODateTime.optional().nullable(),
  contentHash: z.string().min(1),
  updatedAt: ISODateTime,
});
export type CatalogItem = z.infer<typeof CatalogItem>;

/* ------------------------------------------------------------------ */
/*  CRM                                                               */
/* ------------------------------------------------------------------ */

export const PipelineStage = z.object({
  id: UUID,
  organizationId: UUID,
  name: z.string().min(1),
  position: z.number().int(),
  kind: PipelineStageKind,
});
export type PipelineStage = z.infer<typeof PipelineStage>;

export const Project = z.object({
  id: UUID,
  organizationId: UUID,
  name: z.string().min(1),
  kind: ProjectKind,
  status: ProjectStatus,
  metadata: z.record(z.string(), z.unknown()).default({}),
  createdAt: ISODateTime,
  updatedAt: ISODateTime,
});
export type Project = z.infer<typeof Project>;
