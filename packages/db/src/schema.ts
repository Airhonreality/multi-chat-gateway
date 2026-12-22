import {
  pgTable,
  uuid,
  text,
  integer,
  bigint,
  timestamp,
  jsonb,
  boolean,
  pgEnum,
  unique,
  index,
  uniqueIndex,
  primaryKey,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/* ------------------------------------------------------------------ */
/*  Enumeraciones                                                     */
/* ------------------------------------------------------------------ */

export const channelProviderEnum = pgEnum("channel_provider", [
  "cloud-api",
  "instagram-graph",
  "baileys-gateway",
  "simulated",
]);

export const automodeEnum = pgEnum("automode", ["AI_ON", "HUMAN"]);

export const messageDirectionEnum = pgEnum("message_direction", [
  "inbound",
  "outbound",
]);

export const authorTypeEnum = pgEnum("author_type", [
  "contact",
  "ai",
  "human",
  "system",
  // Saliente del historial enviado desde el teléfono u otro dispositivo (docs/08 §3.3).
  "device",
]);

export const contentTypeEnum = pgEnum("content_type", [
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
  // Historial (docs/08 §3.2). Los valores previos siguen existiendo para el tiempo real.
  "media",
  "contact",
  "poll",
  "system",
]);

/** Origen del mensaje: carga de historial (sync inicial/backfill) o llegada en vivo. */
export const messageOriginEnum = pgEnum("message_origin", ["history", "realtime"]);

/** Tipo de chat de WhatsApp (docs/08 §5). */
export const chatKindEnum = pgEnum("chat_kind", ["individual", "group"]);

/** Estado de la importación de historial por conversación (contracts HistoryImportState). */
export const historyImportStateEnum = pgEnum("history_import_state", [
  "pending",
  "importing",
  "complete",
  "partial",
  "paused",
  "failed",
]);

/** Estado de un objeto de medio en el almacenamiento (docs/08 §13.3). */
export const mediaObjectStatusEnum = pgEnum("media_object_status", [
  "uploading",
  "stored",
  "missing",
  "deleted",
]);

export const messageStatusEnum = pgEnum("message_status", [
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

export const outboxKindEnum = pgEnum("outbox_kind", [
  "message.send",
  "channel.typing",
  "conversation.sync",
  "ai.run.request",
]);

export const outboxStatusEnum = pgEnum("outbox_status", [
  "pending",
  "claimed",
  "done",
  "retry",
  "dead",
]);

export const aiStageEnum = pgEnum("ai_stage", [
  "context",
  "analyzer",
  "generator",
  "validator",
  "policy",
  "dispatch",
]);

export const aiRunStatusEnum = pgEnum("ai_run_status", [
  "running",
  "ok",
  "error",
  "timeout",
  "canceled",
]);

export const aiDraftStatusEnum = pgEnum("ai_draft_status", [
  "pending",
  "approved",
  "rejected",
  "superseded",
  "sent",
]);

export const contactSegmentEnum = pgEnum("contact_segment", [
  "lead",
  "in_progress",
  "after_sale",
  "supplier",
  "other",
]);

export const conversationStatusEnum = pgEnum("conversation_status", [
  "open",
  "snoozed",
  "closed",
]);

export const pipelineStageKindEnum = pgEnum("pipeline_stage_kind", [
  "lead",
  "quote",
  "in_production",
  "delivered",
  "closed_won",
  "closed_lost",
]);

export const projectKindEnum = pgEnum("project_kind", [
  "carpinteria",
  "fundacion",
  "otro",
]);

export const projectStatusEnum = pgEnum("project_status", [
  "planned",
  "active",
  "paused",
  "done",
  "cancelled",
]);

export const dataSourceKindEnum = pgEnum("data_source_kind", [
  "postgres_readonly",
  "rest_api",
  "google_sheets",
  "csv_upload",
  "document_upload",
  "webhook_push",
]);

export const dataSourceStatusEnum = pgEnum("data_source_status", [
  "draft",
  "active",
  "paused",
  "error",
]);

export const catalogItemStatusEnum = pgEnum("catalog_item_status", [
  "active",
  "discontinued",
  "draft",
]);

export const membershipRoleEnum = pgEnum("membership_role", [
  "owner",
  "agent",
  "viewer",
]);

export const membershipStatusEnum = pgEnum("membership_status", [
  "active",
  "invited",
  "disabled",
]);

export const channelStatusEnum = pgEnum("channel_status", [
  "connecting",
  "active",
  "degraded",
  "disconnected",
  "disabled",
]);

export const approvalModeEnum = pgEnum("approval_mode", [
  "auto_send",
  "draft_only",
  "approval_required",
]);

export const severityEnum = pgEnum("severity", ["info", "warn", "block"]);

export const validatorVerdictEnum = pgEnum("validator_verdict", [
  "approve",
  "rewrite",
  "escalate",
]);

export const gatewayStatusEnum = pgEnum("gateway_status", [
  "never_connected",
  "online",
  "degraded",
  "offline",
  "disabled",
]);

export const installationStatusEnum = pgEnum("installation_status", [
  "pending",
  "owner_created",
  "completed",
]);

export const dataSourceSyncStatusEnum = pgEnum("data_source_sync_status", [
  "running",
  "ok",
  "partial",
  "error",
]);

export const quoteStatusEnum = pgEnum("quote_status", [
  "draft",
  "sent",
  "accepted",
  "rejected",
  "expired",
]);

export const actorTypeEnum = pgEnum("actor_type", [
  "user",
  "system",
  "ai",
  "channel",
]);

/* ------------------------------------------------------------------ */
/*  Sección 0: Instalación y configuración                            */
/* ------------------------------------------------------------------ */

export const installation = pgTable("installation", {
  id: integer("id").primaryKey(),
  status: installationStatusEnum("status").notNull().default("pending"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  schemaVersion: integer("schema_version").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const appSettings = pgTable(
  "app_settings",
  {
    key: text("key").primaryKey(),
    value: jsonb("value").notNull(),
    updatedByMembershipId: uuid("updated_by_membership_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

/* ------------------------------------------------------------------ */
/*  Sección 1: Organizaciones e identidad                             */
/* ------------------------------------------------------------------ */

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  timezone: text("timezone").notNull().default("UTC"),
  settings: jsonb("settings").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    role: membershipRoleEnum("role").notNull(),
    status: membershipStatusEnum("status").notNull().default("active"),
  },
  (t) => [unique("memberships_org_user_unique").on(t.organizationId, t.userId)]
);

export const resourceGrants = pgTable(
  "resource_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    resourceType: text("resource_type").notNull(),
    resourceId: uuid("resource_id").notNull(),
    access: text("access").notNull(),
  },
  (t) => [
    unique("resource_grants_unique").on(
      t.membershipId,
      t.resourceType,
      t.resourceId,
    ),
  ],
);

/* ------------------------------------------------------------------ */
/*  Sección 2: Canales y credenciales                                 */
/* ------------------------------------------------------------------ */

export const channels = pgTable(
  "channels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    provider: channelProviderEnum("provider").notNull(),
    displayName: text("display_name").notNull(),
    externalAccountId: text("external_account_id").notNull(),
    status: channelStatusEnum("status").notNull().default("connecting"),
    capabilities: jsonb("capabilities").notNull(),
    defaultPersonaId: uuid("default_persona_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("channels_provider_external_unique").on(
      t.organizationId,
      t.provider,
      t.externalAccountId,
    ),
  ],
);

export const channelHealthEvents = pgTable("channel_health_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  channelId: uuid("channel_id")
    .notNull()
    .references(() => channels.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  detail: jsonb("detail").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------ */
/*  Sección 2b: Gateways                                              */
/* ------------------------------------------------------------------ */

export const gateways = pgTable("gateways", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").references(() => channels.id, {
    onDelete: "set null",
  }),
  label: text("label"),
  secretId: uuid("secret_id"),
  lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
  status: gatewayStatusEnum("status").notNull().default("never_connected"),
  version: text("version"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Estados de un comando de envío al gateway (packages/channel-baileys-client, command-store.ts). */
export const gatewayCommandStatusEnum = pgEnum("gateway_command_status", [
  "queued",
  "delivered",
  "sent",
  "unknown",
  "rejected",
  "cancelled",
]);

/**
 * Cola de envíos hacia el gateway local (respaldo por consulta, docs/03 §7.3). `id` es el clientRef del
 * mensaje. El texto se borra al recibir el acuse: la cola no conserva el contenido enviado.
 */
export const gatewayCommands = pgTable(
  "gateway_commands",
  {
    id: uuid("id").primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    gatewayId: uuid("gateway_id")
      .notNull()
      .references(() => gateways.id, { onDelete: "cascade" }),
    jid: text("jid").notNull(),
    text: text("text"),
    status: gatewayCommandStatusEnum("status").notNull().default("queued"),
    providerMessageId: text("provider_message_id"),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    ackedAt: timestamp("acked_at", { withTimezone: true }),
  },
  (t) => [index("gateway_commands_gateway_status_idx").on(t.gatewayId, t.status, t.createdAt)],
);

/**
 * Códigos de dispositivo del gateway (ADR-017). El gateway pide un código corto, lo muestra en su salida
 * y sondea; el operador lo aprueba en /canales. Solo se guarda el hash (sha256) del código. Un código se
 * aprueba una vez y su credencial se recoge una sola vez (consumed_at). Sin valores en claro.
 */
export const gatewayDeviceCodes = pgTable(
  "gateway_device_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull().unique(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedByMembershipId: uuid("approved_by_membership_id"),
    gatewayId: uuid("gateway_id").references(() => gateways.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id").references(() => channels.id, { onDelete: "cascade" }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => [
    index("gateway_device_codes_org_expires_idx").on(t.organizationId, t.expiresAt),
    check("gateway_device_codes_expiry_check", sql`${t.expiresAt} > ${t.requestedAt}`),
  ],
);

/* ------------------------------------------------------------------ */
/*  Sección 3: Contactos y conversaciones                             */
/* ------------------------------------------------------------------ */

export const contacts = pgTable("contacts", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  displayName: text("display_name").notNull(),
  // Rango (DP2) y marca del nombre guardado (unidad 2b). Nullable: las filas anteriores no los tienen (cuentan como 0).
  displayNameRango: integer("display_name_rango"),
  displayNameMarca: bigint("display_name_marca", { mode: "number" }),
  phoneE164: text("phone_e164"),
  email: text("email"),
  tags: text("tags").array().notNull().default([]),
  stageId: uuid("stage_id"),
  projectId: uuid("project_id"),
  segment: contactSegmentEnum("segment").notNull().default("other"),
  notesPinned: text("notes_pinned"),
  ownerMembershipId: uuid("owner_membership_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("contacts_org_phone_unique")
    .on(t.organizationId, t.phoneE164)
    .where(sql`phone_e164 is not null`),
  // Búsqueda global (CRM): por etapa, por nombre (prefijo y orden) y por etiqueta.
  index("contacts_org_stage_idx").on(t.organizationId, t.stageId),
  index("contacts_org_name_idx").on(t.organizationId, sql`lower(${t.displayName})`),
  index("contacts_tags_gin_idx").using("gin", t.tags),
]);

export const contactIdentities = pgTable(
  "contact_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  },
  (t) => [
    unique("contact_identities_channel_external_unique").on(
      t.channelId,
      t.externalId,
    ),
  ],
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    identityId: uuid("identity_id"),
    automode: automodeEnum("automode").notNull().default("HUMAN"),
    automodeReason: text("automode_reason"),
    automodeChangedAt: timestamp("automode_changed_at", { withTimezone: true }),
    version: bigint("version", { mode: "number" }).notNull().default(0),
    lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    assigneeMembershipId: uuid("assignee_membership_id"),
    status: conversationStatusEnum("status").notNull().default("open"),
    unreadCount: integer("unread_count").notNull().default(0),
    /** JID del chat en WhatsApp (contacto o grupo). Null en conversaciones solo de tiempo real anteriores. */
    chatJid: text("chat_jid"),
    chatKind: chatKindEnum("chat_kind"),
    chatDisplayName: text("chat_display_name"),
    // Rango (DP2) y marca del nombre de chat (unidad 2b). Nullable: las filas anteriores cuentan como 0.
    chatDisplayNameRango: integer("chat_display_name_rango"),
    chatDisplayNameMarca: bigint("chat_display_name_marca", { mode: "number" }),
    // Estado del chat en WhatsApp (H5): fijado, archivado y hora de su última actividad. Aditivo: sin dato, null o false.
    pinnedAt: timestamp("pinned_at", { withTimezone: true }),
    archived: boolean("archived").notNull().default(false),
    waConversationTimestamp: timestamp("wa_conversation_timestamp", { withTimezone: true }),
    historyState: historyImportStateEnum("history_state").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("conversations_channel_identity_unique").on(
      t.channelId,
      t.identityId,
    ),
    // Un chat de WhatsApp es una sola conversación por canal (docs/08 §3.3, dedupe).
    uniqueIndex("conversations_channel_chat_jid_unique")
      .on(t.channelId, t.chatJid)
      .where(sql`chat_jid is not null`),
    // Bandeja: conversaciones de la organización por última actividad.
    index("conversations_org_last_message_idx").on(t.organizationId, t.lastMessageAt),
    index("conversations_org_history_state_idx").on(t.organizationId, t.channelId, t.historyState),
  ],
);

/* ------------------------------------------------------------------ */
/*  Medios del historial (docs/08 §3.4, §13.3)                        */
/* ------------------------------------------------------------------ */

/**
 * Metadatos de un objeto en el almacenamiento (puerto MediaStorage). `object_key` es
 * `media/<organizationId>/<sha256>`, así que es estable y deduplica archivos reenviados.
 * No guarda bytes. Los mensajes referencian el medio por `objectKey` dentro de `content`.
 */
export const mediaObjects = pgTable(
  "media_objects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    objectKey: text("object_key").notNull(),
    sha256: text("sha256").notNull(),
    mimeType: text("mime_type").notNull(),
    fileSize: bigint("file_size", { mode: "number" }).notNull(),
    status: mediaObjectStatusEnum("status").notNull().default("uploading"),
    /** Id de la subida multipart en el proveedor, mientras esté en curso. */
    uploadId: text("upload_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("media_objects_object_key_unique").on(t.objectKey),
    uniqueIndex("media_objects_org_sha256_unique").on(t.organizationId, t.sha256),
    index("media_objects_org_status_idx").on(t.organizationId, t.status, t.updatedAt),
    check("media_objects_file_size_nonneg", sql`file_size >= 0`),
  ],
);

/**
 * Estado de la importación de historial por canal (plan §3.3, §13.4). El gateway reporta su
 * progreso cada pocos segundos; la UI lo lee; las órdenes de pausa/reanudación quedan pendientes
 * hasta que el gateway las recoge en su siguiente reporte.
 */
export const historyImportProgress = pgTable(
  "history_import_progress",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    progress: jsonb("progress").notNull().default({}),
    /** Orden pendiente para el gateway: pause | resume | retry_failed. Null = ninguna. */
    pendingControl: text("pending_control"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.channelId] })],
);

/* ------------------------------------------------------------------ */
/*  Sección 4: Mensajes y eventos de entrega                          */
/* ------------------------------------------------------------------ */

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    direction: messageDirectionEnum("direction").notNull(),
    authorType: authorTypeEnum("author_type").notNull(),
    authorMembershipId: uuid("author_membership_id"),
    aiRunId: uuid("ai_run_id"),
    contentType: contentTypeEnum("content_type").notNull(),
    body: text("body"),
    content: jsonb("content").notNull().default({}),
    status: messageStatusEnum("status").notNull().default("received"),
    providerMessageId: text("provider_message_id"),
    /**
     * Canal del mensaje, denormalizado desde la conversación para la clave de deduplicación
     * (channel_id, provider_message_id). Lo rellena el trigger messages_set_channel si la
     * inserción no lo trae (migración 0007).
     */
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    clientRef: text("client_ref").notNull(),
    error: jsonb("error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** Fecha original del mensaje en WhatsApp. Null en mensajes de tiempo real (se usa created_at). */
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    /** Eliminado para todos. El cuerpo y el contenido se vacían al marcarlo (ver history-repo). */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    quotedProviderMessageId: text("quoted_provider_message_id"),
    origin: messageOriginEnum("origin").notNull().default("realtime"),
    senderJid: text("sender_jid"),
    senderDisplayName: text("sender_display_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("messages_conversation_seq_unique").on(t.conversationId, t.seq),
    unique("messages_conversation_client_ref_unique").on(
      t.conversationId,
      t.clientRef,
    ),
    // Dedupe por id de WhatsApp entre historial y tiempo real. Parcial: los mensajes
    // sin id de proveedor (p. ej. salientes creados en el CRM) no entran en el índice.
    uniqueIndex("messages_channel_provider_message_unique")
      .on(t.channelId, t.providerMessageId)
      .where(sql`provider_message_id is not null`),
    // Resolver citas (quoted) dentro del canal.
    index("messages_channel_quoted_idx")
      .on(t.channelId, t.quotedProviderMessageId)
      .where(sql`quoted_provider_message_id is not null`),
  ],
);

export const inboundEvents = pgTable(
  "inbound_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    providerEventId: text("provider_event_id").notNull(),
    payloadRaw: jsonb("payload_raw").notNull(),
    signatureVerified: boolean("signature_verified").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: jsonb("last_error"),
  },
  (t) => [
    unique("inbound_events_channel_provider_unique").on(
      t.channelId,
      t.providerEventId,
    ),
  ],
);

/**
 * Recibos de entrega que llegan antes que el wamid del mensaje (carrera con el relay). Se aplican
 * al guardar el id de proveedor (ver core: applyDeliveryStatus y drainPendingReceipts). Migración 0005.
 */
export const pendingReceipts = pgTable(
  "pending_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    providerMessageId: text("provider_message_id").notNull(),
    status: text("status").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    errorCode: text("error_code"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("pending_receipts_org_wamid_status_unique").on(t.organizationId, t.providerMessageId, t.status)],
);

export const messageReceipts = pgTable("message_receipts", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id")
    .notNull()
    .references(() => messages.id, { onDelete: "cascade" }),
  status: text("status").notNull(),
  providerTimestamp: timestamp("provider_timestamp", { withTimezone: true }),
  raw: jsonb("raw").notNull().default({}),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
});

/* ------------------------------------------------------------------ */
/*  Sección 5: Outbox                                                 */
/* ------------------------------------------------------------------ */

export const outbox = pgTable(
  "outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    aggregateType: text("aggregate_type"),
    aggregateId: uuid("aggregate_id"),
    kind: outboxKindEnum("kind").notNull(),
    payload: jsonb("payload").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    status: outboxStatusEnum("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    claimedBy: text("claimed_by"),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    lastError: jsonb("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("outbox_kind_dedupe_unique").on(t.kind, t.dedupeKey),
    index("outbox_status_next_attempt_idx").on(
      t.status,
      t.nextAttemptAt,
    ),
  ],
);

/* ------------------------------------------------------------------ */
/*  Sección 6: Pipeline de IA y personalidades                        */
/* ------------------------------------------------------------------ */

export const personas = pgTable("personas", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  activePromptVersionId: uuid("active_prompt_version_id"),
  policy: jsonb("policy").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const promptVersions = pgTable(
  "prompt_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    personaId: uuid("persona_id").references(() => personas.id, {
      onDelete: "cascade",
    }),
    role: text("role").notNull(),
    version: integer("version").notNull(),
    content: text("content").notNull(),
    contentHash: text("content_hash").notNull(),
    createdByMembershipId: uuid("created_by_membership_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("prompt_versions_persona_role_version_unique").on(
      t.personaId,
      t.role,
      t.version,
    ),
  ],
);

export const aiModelProfiles = pgTable(
  "ai_model_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    version: integer("version").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    params: jsonb("params").notNull().default({}),
    timeoutMs: integer("timeout_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("ai_model_profiles_org_role_version_unique").on(
      t.organizationId,
      t.role,
      t.version,
    ),
  ],
);

export const aiRuns = pgTable("ai_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  conversationId: uuid("conversation_id").references(() => conversations.id, {
    onDelete: "set null",
  }),
  triggeringMessageId: uuid("triggering_message_id").references(() => messages.id, {
    onDelete: "set null",
  }),
  stage: aiStageEnum("stage").notNull(),
  promptVersionId: uuid("prompt_version_id"),
  modelProfileId: uuid("model_profile_id"),
  inputHash: text("input_hash"),
  input: jsonb("input"),
  output: jsonb("output"),
  status: aiRunStatusEnum("status").notNull().default("running"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  costMicroUsd: bigint("cost_micro_usd", { mode: "number" }),
  latencyMs: integer("latency_ms"),
  error: jsonb("error"),
  langfuseTraceId: text("langfuse_trace_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

export const aiDrafts = pgTable("ai_drafts", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  conversationId: uuid("conversation_id")
    .notNull()
    .references(() => conversations.id, { onDelete: "cascade" }),
  messageId: uuid("message_id").references(() => messages.id, {
    onDelete: "set null",
  }),
  aiRunId: uuid("ai_run_id").references(() => aiRuns.id, {
    onDelete: "set null",
  }),
  reason: text("reason").notNull(),
  body: text("body").notNull(),
  actions: jsonb("actions").notNull().default({}),
  status: aiDraftStatusEnum("status").notNull().default("pending"),
  decidedByMembershipId: uuid("decided_by_membership_id"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const validationFindings = pgTable("validation_findings", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  aiRunId: uuid("ai_run_id")
    .notNull()
    .references(() => aiRuns.id, { onDelete: "cascade" }),
  ruleCode: text("rule_code").notNull(),
  severity: severityEnum("severity").notNull(),
  detail: jsonb("detail"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------ */
/*  Sección 7: Fuentes de datos y catálogo                            */
/* ------------------------------------------------------------------ */

export const dataSources = pgTable("data_sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  kind: dataSourceKindEnum("kind").notNull(),
  name: text("name").notNull(),
  status: dataSourceStatusEnum("status").notNull().default("draft"),
  config: jsonb("config").notNull(),
  secretId: uuid("secret_id"),
  mapping: jsonb("mapping"),
  syncSchedule: text("sync_schedule"),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  nextSyncAt: timestamp("next_sync_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const dataSourceSyncs = pgTable("data_source_syncs", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  dataSourceId: uuid("data_source_id")
    .notNull()
    .references(() => dataSources.id, { onDelete: "cascade" }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  status: dataSourceSyncStatusEnum("status").notNull(),
  cursor: jsonb("cursor"),
  recordsUpserted: integer("records_upserted"),
  recordsDeleted: integer("records_deleted"),
  errors: jsonb("errors"),
});

export const catalogItems = pgTable(
  "catalog_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    dataSourceId: uuid("data_source_id").references(() => dataSources.id, {
      onDelete: "set null",
    }),
    externalId: text("external_id").notNull(),
    sku: text("sku"),
    name: text("name").notNull(),
    description: text("description"),
    category: text("category"),
    unit: text("unit"),
    priceMinor: bigint("price_minor", { mode: "number" }),
    currency: text("currency"),
    attributes: jsonb("attributes").notNull().default({}),
    status: catalogItemStatusEnum("status").notNull().default("active"),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    contentHash: text("content_hash").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("catalog_items_source_external_unique").on(
      t.dataSourceId,
      t.externalId,
    ),
    index("catalog_items_org_sku_idx").on(t.organizationId, t.sku),
    index("catalog_items_org_category_idx").on(t.organizationId, t.category),
  ],
);

export const documentChunks = pgTable(
  "document_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    dataSourceId: uuid("data_source_id")
      .notNull()
      .references(() => dataSources.id, { onDelete: "cascade" }),
    documentId: text("document_id").notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    content: text("content").notNull(),
    sourceLocator: jsonb("source_locator").notNull().default({}),
    contentHash: text("content_hash").notNull(),
  },
  (t) => [
    unique("document_chunks_document_chunk_unique").on(
      t.documentId,
      t.chunkIndex,
    ),
  ],
);

/* ------------------------------------------------------------------ */
/*  Sección 8: Proyectos, pipeline comercial y notas                  */
/* ------------------------------------------------------------------ */

export const pipelineStages = pgTable(
  "pipeline_stages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    kind: pipelineStageKindEnum("kind").notNull(),
  },
  (t) => [
    unique("pipeline_stages_org_position_unique").on(
      t.organizationId,
      t.position,
    ),
  ],
);

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  kind: projectKindEnum("kind").notNull(),
  status: projectStatusEnum("status").notNull().default("planned"),
  metadata: jsonb("metadata").notNull().default({}),
  contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  stageId: uuid("stage_id").references(() => pipelineStages.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const quotes = pgTable("quotes", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id")
    .notNull()
    .references(() => contacts.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").references(() => projects.id, {
    onDelete: "set null",
  }),
  status: quoteStatusEnum("status").notNull().default("draft"),
  currency: text("currency").notNull().default("EUR"),
  subtotalMinor: bigint("subtotal_minor", { mode: "number" }),
  taxMinor: bigint("tax_minor", { mode: "number" }),
  totalMinor: bigint("total_minor", { mode: "number" }),
  lines: jsonb("lines").notNull(),
  validUntil: timestamp("valid_until", { withTimezone: true }),
  createdByMembershipId: uuid("created_by_membership_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const notes = pgTable("notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id")
    .notNull()
    .references(() => contacts.id, { onDelete: "cascade" }),
  conversationId: uuid("conversation_id").references(() => conversations.id, {
    onDelete: "set null",
  }),
  authorMembershipId: uuid("author_membership_id"),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("notes_org_contact_created_idx").on(t.organizationId, t.contactId, t.createdAt),
]);

export const tags = pgTable("tags", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
}, (t) => [
  uniqueIndex("tags_org_name_unique").on(t.organizationId, t.name),
]);

export const contactTags = pgTable(
  "contact_tags",
  {
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.contactId, t.tagId] }),
    index("contact_tags_tag_idx").on(t.tagId),
  ]
);

/** Segmentos guardados: filtro JSON y último recuento (se recalcula al cambiar datos). */
export const segments = pgTable(
  "segments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    filter: jsonb("filter").notNull().default({}),
    memberCount: integer("member_count").notNull().default(0),
    computedAt: timestamp("computed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("segments_org_name_unique").on(t.organizationId, t.name),
    check("segments_member_count_nonneg", sql`member_count >= 0`),
  ],
);

/* ------------------------------------------------------------------ */
/*  Sección 9: Auditoría                                              */
/* ------------------------------------------------------------------ */

export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  actorType: actorTypeEnum("actor_type").notNull(),
  actorId: text("actor_id").notNull(),
  action: text("action").notNull(),
  entityType: text("entity_type"),
  entityId: uuid("entity_id"),
  before: jsonb("before"),
  after: jsonb("after"),
  correlationId: text("correlation_id"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("audit_log_org_entity_idx").on(t.organizationId, t.entityType, t.entityId),
]);

/* ------------------------------------------------------------------ */
/*  Sección 12: Secretos cifrados                                     */
/* ------------------------------------------------------------------ */

export const secrets = pgTable(
  "secrets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    ownerType: text("owner_type").notNull(),
    ownerId: uuid("owner_id"),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    authTag: text("auth_tag").notNull(),
    keyVersion: integer("key_version").notNull(),
    fingerprint: text("fingerprint"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("secrets_org_name_active_unique")
      .on(t.organizationId, t.name)
      .where(sql`revoked_at is null`),
  ],
);

/* ------------------------------------------------------------------ */
/*  Exportaciones                                                     */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/*  E5 live: presupuesto de IA y deduplicación de ai.run (migración 0004) */
/* ------------------------------------------------------------------ */

/** Consumo diario de IA por organización (micro-USD). Es el puerto AiBudgetPort. */
export const aiBudgetUsage = pgTable(
  "ai_budget_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    day: text("day").notNull(),
    spentMicroUsd: bigint("spent_micro_usd", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("ai_budget_usage_org_day_unique").on(t.organizationId, t.day),
  ],
);

/**
 * Reservas de ejecución de `ai.run.requested` (AiRunDedupePort). Tabla de sistema sin
 * `organization_id`: la clave es el id del evento, único en la instancia. Solo la usa la
 * conexión de servicio; no tiene RLS porque no contiene datos de negocio.
 */
export const aiRunClaims = pgTable("ai_run_claims", {
  eventKey: text("event_key").primaryKey(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------ */
/*  E14 agentes y flujos en grafo, herramientas (migración 0011)       */
/*  Ver docs/decisions/e14-agentes-mcp.md, sección 7.                 */
/*  Las versiones son inmutables: un trigger (en la migración) impide  */
/*  UPDATE y DELETE sobre agent_versions y flow_versions.             */
/* ------------------------------------------------------------------ */

/** Agente: identidad estable. Su configuración vive en agent_versions. */
export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    status: text("status").notNull().default("activo"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("agents_org_name_unique").on(t.organizationId, t.name),
    check("agents_status_check", sql`${t.status} in ('activo', 'archivado')`),
  ],
);

/** Versión inmutable de un agente. `config` es un AgentDefinition validado por la aplicación. */
export const agentVersions = pgTable(
  "agent_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    config: jsonb("config").notNull(),
    contentHash: text("content_hash").notNull(),
    createdByMembershipId: uuid("created_by_membership_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("agent_versions_agent_version_unique").on(t.agentId, t.version),
    check("agent_versions_version_check", sql`${t.version} >= 1`),
  ],
);

/** Flujo: identidad estable. Su grafo vive en flow_versions. */
export const flows = pgTable(
  "flows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    status: text("status").notNull().default("activo"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("flows_org_name_unique").on(t.organizationId, t.name),
    check("flows_status_check", sql`${t.status} in ('activo', 'archivado')`),
  ],
);

/** Versión inmutable de un flujo. `graph` es un FlowDefinition validado por la aplicación. */
export const flowVersions = pgTable(
  "flow_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    flowId: uuid("flow_id")
      .notNull()
      .references(() => flows.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    graph: jsonb("graph").notNull(),
    contentHash: text("content_hash").notNull(),
    createdByMembershipId: uuid("created_by_membership_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("flow_versions_flow_version_unique").on(t.flowId, t.version),
    check("flow_versions_version_check", sql`${t.version} >= 1`),
  ],
);

/**
 * Fuente de herramientas (MCP, base de datos o HTTP). `config` NUNCA contiene valores de secretos:
 * los secretos se referencian por nombre en `secret_refs` y viven en la tabla `secrets` cifrada.
 */
export const toolSources = pgTable(
  "tool_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    config: jsonb("config").notNull().default({}),
    /** Lista de `{ campo, secreto }`: `secreto` es el nombre de un registro de `secrets`. */
    secretRefs: jsonb("secret_refs").notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("tool_sources_org_name_unique").on(t.organizationId, t.name),
    check("tool_sources_kind_check", sql`${t.kind} in ('mcp', 'base_datos', 'http')`),
  ],
);

/**
 * Definición de herramienta de una fuente. `tool_id` tiene forma `origen.nombre` (ToolId de contracts).
 * Único por organización: el registro de herramientas de core se indexa por id, así que dos fuentes
 * no pueden publicar el mismo id.
 */
export const toolDefs = pgTable(
  "tool_defs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => toolSources.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    toolId: text("tool_id").notNull(),
    inputSchema: jsonb("input_schema").notNull(),
    readOnly: boolean("read_only").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("tool_defs_org_tool_unique").on(t.organizationId, t.toolId)],
);

export const schema = {
  installation,
  appSettings,
  organizations,
  memberships,
  resourceGrants,
  channels,
  channelHealthEvents,
  gateways,
  gatewayCommands,
  gatewayDeviceCodes,
  contacts,
  contactIdentities,
  conversations,
  messages,
  mediaObjects,
  inboundEvents,
  messageReceipts,
  outbox,
  personas,
  promptVersions,
  aiModelProfiles,
  aiRuns,
  aiDrafts,
  validationFindings,
  dataSources,
  dataSourceSyncs,
  catalogItems,
  documentChunks,
  pipelineStages,
  projects,
  quotes,
  notes,
  tags,
  contactTags,
  segments,
  auditLog,
  secrets,
  aiBudgetUsage,
  aiRunClaims,
  pendingReceipts,
  agents,
  agentVersions,
  flows,
  flowVersions,
  toolSources,
  toolDefs,
} as const;

/* Better Auth (E12): tablas de identidad, sin organization_id. Ver auth-schema.ts. */
export * from "./auth-schema";
