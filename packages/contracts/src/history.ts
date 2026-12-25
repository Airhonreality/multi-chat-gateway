import { z } from "zod";
import { ISODateTime, UUID } from "./schemas";
import { VoiceNoteTranscription } from "./transcription";

/**
 * Contrato de historial (docs/08-plan-historial-completo.md). Versión 2: cubre entrantes y salientes,
 * todos los tipos de contenido y medios por referencia a almacenamiento. El contrato v1
 * (InboundEventV1) sigue vigente para el tiempo real.
 */

/** Clave de objeto en el almacenamiento de medios: `media/<organizationId>/<sha256>`. */
export const MediaObjectKey = z.string().regex(/^media\/[0-9a-f-]{36}\/[0-9a-f]{64}$/, "clave de medio inválida");
export type MediaObjectKey = z.infer<typeof MediaObjectKey>;

export const HistoryMediaKind = z.enum(["image", "video", "audio", "document", "sticker"]);
export type HistoryMediaKind = z.infer<typeof HistoryMediaKind>;

/** Medio de un mensaje. `objectKey` está presente cuando el archivo ya está en el almacenamiento. */
export const HistoryMedia = z.object({
  kind: HistoryMediaKind,
  mimeType: z.string().min(1),
  fileName: z.string().nullable(),
  fileSize: z.number().int().nonnegative().nullable(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  objectKey: MediaObjectKey.nullable(),
  voiceNote: z.boolean().default(false),
  /** null = disponible. Texto corto cuando no se pudo obtener (expirado, no reenviable, etc.). */
  unavailableReason: z.string().nullable(),
  caption: z.string().nullable(),
  /** Estado de la transcripción de una nota de voz. Lo escribe el núcleo (trabajador); el gateway no lo envía. */
  transcription: VoiceNoteTranscription.optional(),
});
export type HistoryMedia = z.infer<typeof HistoryMedia>;

export const HistoryContent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string().max(65_536) }),
  z.object({ type: z.literal("media"), media: HistoryMedia }),
  z.object({ type: z.literal("location"), lat: z.number(), lng: z.number(), label: z.string().nullable() }),
  z.object({ type: z.literal("contact"), displayName: z.string(), vcard: z.string().nullable() }),
  z.object({ type: z.literal("poll"), question: z.string(), options: z.array(z.string()).max(12) }),
  z.object({ type: z.literal("system"), text: z.string() }),
  z.object({ type: z.literal("unsupported"), rawType: z.string() }),
]);
export type HistoryContent = z.infer<typeof HistoryContent>;

export const HistoryEventV2 = z.object({
  schemaVersion: z.literal(2),
  organizationId: UUID,
  channelId: UUID,
  provider: z.literal("baileys-gateway"),
  /** Id del mensaje en WhatsApp. Clave de deduplicación por (canal, providerMessageId). */
  providerMessageId: z.string().min(1),
  /** Chat (contacto o grupo) al que pertenece el mensaje. */
  chatJid: z.string().min(1),
  chatKind: z.enum(["individual", "group"]),
  chatDisplayName: z.string().nullable(),
  /**
   * Rango del nombre de chat (DP2): 3 agenda, 2 nombre de chat de WhatsApp, 1 pushName, 0 heredado sin rango. Opcional:
   * ausente = 2 (nombre de chat), como en los eventos anteriores a la unidad 2b.
   */
  chatDisplayNameRango: z.number().int().min(0).max(3).nullable().optional(),
  /** Marca del nombre de chat, en ms desde la época. Opcional: ausente = marca del mensaje (occurredAt). */
  chatDisplayNameMarca: z.number().int().nonnegative().nullable().optional(),
  /**
   * Alias del chat (remoteJidAlt de Baileys): si `chatJid` es un @lid y el proveedor conoce su número,
   * el @s.whatsapp.net del mismo contacto. El núcleo enruta a la conversación del número. Ausente o null:
   * comportamiento anterior.
   */
  chatAlternateJid: z.string().min(1).nullable().optional(),
  direction: z.enum(["inbound", "outbound"]),
  /** Remitente en grupos y en mensajes entrantes; null en salientes propios. */
  senderJid: z.string().nullable(),
  senderDisplayName: z.string().nullable(),
  occurredAt: ISODateTime,
  quotedProviderMessageId: z.string().nullable(),
  editedAt: ISODateTime.nullable(),
  deletedAt: ISODateTime.nullable(),
  content: HistoryContent,
  /** `history` = sincronización inicial o backfill; `realtime` = llegó en vivo. */
  origin: z.enum(["history", "realtime"]),
});
export type HistoryEventV2 = z.infer<typeof HistoryEventV2>;

/**
 * Estado de un chat de WhatsApp (H5): fijado, archivado y hora de su última actividad según WhatsApp. Es un contrato
 * aparte del historial de mensajes, que no cambia. Va por `POST /api/gateway/chat-states` en lotes de hasta
 * HISTORY_CHAT_STATES_MAX, y es de actualización parcial: un campo ausente no cambia lo guardado.
 *
 *  - `pinnedAt`: hora en que se fijó el chat (ISO), o null si está desfijado. Ausente = sin cambio.
 *  - `archived`: true si el chat está archivado (WhatsApp lo oculta de la lista principal). Ausente = sin cambio.
 *  - `waConversationAt`: hora de la última actividad del chat según WhatsApp (ISO), o null. Ausente = sin cambio.
 *
 * Compatibilidad: un gateway anterior no envía esta ruta y un núcleo anterior la responde 404; los dos siguen
 * funcionando con el historial de mensajes. El núcleo solo actualiza chats que ya tienen conversación (un chat sin
 * mensajes no aparece en la bandeja).
 *
 * Pregunta abierta (sin verificar contra WhatsApp): no se sabe si `messaging-history.set` de una sesión ya vinculada trae
 * `pinned` y `archived` de los chats existentes. Hasta comprobarlo, el estado de un chat antiguo llega en su primer
 * `chats.update` o en la siguiente sincronización completa. El gateway vivo no se reinicia para comprobarlo.
 */
export const HISTORY_CHAT_STATES_MAX = 100;

export const HistoryChatState = z.object({
  schemaVersion: z.literal(1),
  organizationId: UUID,
  channelId: UUID,
  provider: z.literal("baileys-gateway"),
  chatJid: z.string().min(1),
  pinnedAt: ISODateTime.nullable().optional(),
  archived: z.boolean().optional(),
  waConversationAt: ISODateTime.nullable().optional(),
});
export type HistoryChatState = z.infer<typeof HistoryChatState>;

export const HistoryChatStateBatch = z.object({
  states: z.array(HistoryChatState).min(1).max(HISTORY_CHAT_STATES_MAX),
});
export type HistoryChatStateBatch = z.infer<typeof HistoryChatStateBatch>;

/** Tope de chats fijados en una instantánea. WhatsApp admite pocos fijados; el tope solo evita un lote desbocado. */
export const HISTORY_CHAT_PINS_MAX = 1000;

/**
 * Lista COMPLETA de chats fijados del canal, tras una instantánea completa del app state (R3). Un fijado de la base que
 * no está en la lista se desfija. El gateway no la envía nunca con eventos parciales: solo tras una instantánea completa.
 */
export const HistoryChatPinsSnapshot = z.object({
  schemaVersion: z.literal(1),
  organizationId: UUID,
  channelId: UUID,
  provider: z.literal("baileys-gateway"),
  pinnedChatJids: z.array(z.string().min(1)).max(HISTORY_CHAT_PINS_MAX),
});
export type HistoryChatPinsSnapshot = z.infer<typeof HistoryChatPinsSnapshot>;

export const HistoryChatPinsResponse = z.object({
  desfijados: z.number().int().nonnegative(),
});
export type HistoryChatPinsResponse = z.infer<typeof HistoryChatPinsResponse>;

/** Tope de pares teléfono ↔ @lid por envío (un lote). El gateway parte la lista en lotes de este tamaño. */
export const HISTORY_LID_IDENTITIES_MAX = 500;

/** Un par del almacén de Baileys: el número del chat y el @lid de su mismo contacto. */
export const HistoryLidIdentityPair = z.object({
  telefono: z.string().regex(/@s\.whatsapp\.net$/),
  lid: z.string().regex(/@lid$/),
});
export type HistoryLidIdentityPair = z.infer<typeof HistoryLidIdentityPair>;

/**
 * Pares teléfono ↔ @lid que el almacén de Baileys ya conoce para chats con número (sesión 3). El núcleo guarda el @lid
 * como identidad del contacto solo si el número tiene conversación en el canal; sin conversación no crea nada. Repetirlo
 * no duplica identidades.
 */
export const HistoryLidIdentitiesSnapshot = z.object({
  schemaVersion: z.literal(1),
  organizationId: UUID,
  channelId: UUID,
  provider: z.literal("baileys-gateway"),
  mapeos: z.array(HistoryLidIdentityPair).min(1).max(HISTORY_LID_IDENTITIES_MAX),
});
export type HistoryLidIdentitiesSnapshot = z.infer<typeof HistoryLidIdentitiesSnapshot>;

export const HistoryLidIdentitiesResponse = z.object({
  aplicados: z.number().int().nonnegative(),
});
export type HistoryLidIdentitiesResponse = z.infer<typeof HistoryLidIdentitiesResponse>;

/** Respuesta por estado, en el mismo orden. `aplicado: false` = el chat no tiene conversación todavía (no es error). */
export type HistoryChatStateResult =
  | { chatJid: string; ok: true; aplicado: boolean }
  | { chatJid: string; ok: false; code: string };

/** Estados de la importación de historial, por chat y global. */
export const HistoryImportState = z.enum(["pending", "importing", "complete", "partial", "paused", "failed"]);
export type HistoryImportState = z.infer<typeof HistoryImportState>;

/* ------------------------------------------------------------------ */
/*  Subida de medios                                                   */
/* ------------------------------------------------------------------ */

export const MediaUploadPlanRequest = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  mimeType: z.string().min(1),
  fileSize: z.number().int().positive(),
});
export type MediaUploadPlanRequest = z.infer<typeof MediaUploadPlanRequest>;

/**
 * Respuesta del núcleo. `alreadyStored` = true: no hay que subir nada (deduplicación por sha256).
 * `direct` = el gateway sube por URLs firmadas (S3/R2, multipart si `parts` tiene más de una).
 * `local` = el adaptador `fs` acepta un PUT al `url` indicado (solo desarrollo local).
 */
export const MediaUploadPlan = z.object({
  objectKey: MediaObjectKey,
  alreadyStored: z.boolean(),
  mode: z.enum(["direct", "local"]).nullable(),
  uploadId: z.string().nullable(),
  partSize: z.number().int().positive().nullable(),
  parts: z.array(z.object({ partNumber: z.number().int().positive(), url: z.string().url(), expiresAt: ISODateTime })),
});
export type MediaUploadPlan = z.infer<typeof MediaUploadPlan>;

/** Cancelación de una subida multipart abierta (el gateway la usa al fallar a mitad). */
export const MediaUploadAbort = z.object({
  objectKey: MediaObjectKey,
  uploadId: z.string().nullable(),
});
export type MediaUploadAbort = z.infer<typeof MediaUploadAbort>;

export const MediaUploadComplete = z.object({
  objectKey: MediaObjectKey,
  uploadId: z.string().nullable(),
  parts: z.array(z.object({ partNumber: z.number().int().positive(), etag: z.string() })),
});
export type MediaUploadComplete = z.infer<typeof MediaUploadComplete>;

/* ------------------------------------------------------------------ */
/*  Control de la importación (gateway ⇄ operador)                     */
/* ------------------------------------------------------------------ */

export const HistoryControlCommand = z.object({
  action: z.enum(["pause", "resume", "retry_failed"]),
});
export type HistoryControlCommand = z.infer<typeof HistoryControlCommand>;

export const HistoryProgress = z.object({
  state: HistoryImportState,
  messagesImported: z.number().int().nonnegative(),
  mediaUploaded: z.number().int().nonnegative(),
  mediaUnavailable: z.number().int().nonnegative(),
  chatsTotal: z.number().int().nonnegative(),
  chatsComplete: z.number().int().nonnegative(),
  queuePending: z.number().int().nonnegative(),
  queueDead: z.number().int().nonnegative(),
  updatedAt: ISODateTime,
});
export type HistoryProgress = z.infer<typeof HistoryProgress>;

/**
 * Estado de importación de un chat, que el gateway informa al completarlo o parcializarlo. Se identifica
 * por JID (la conversación se localiza por canal + chatJid). Respuesta: `{ updated }`; false si el chat aún
 * no tiene conversación en la base.
 */
export const HistoryChatStateRequest = z.object({
  chatJid: z.string().min(1),
  state: z.enum(["pending", "importing", "complete", "partial"]),
});
export type HistoryChatStateRequest = z.infer<typeof HistoryChatStateRequest>;

/** Causa por la que el núcleo no aplica el estado: hoy, que el chat no tiene conversación en el canal. */
export const HISTORY_CHAT_STATE_MOTIVOS = ["sin_conversacion"] as const;

export const HistoryChatStateResponse = z.object({
  updated: z.boolean(),
  motivo: z.enum(HISTORY_CHAT_STATE_MOTIVOS).optional(),
});
export type HistoryChatStateResponse = z.infer<typeof HistoryChatStateResponse>;

/**
 * Lote de estados de importación: un solo POST a la misma ruta para varios chats (el gateway agrupa sus cambios). Máximo
 * HISTORY_CHAT_STATE_BATCH_MAX por petición. Respuesta: `results` en el mismo orden que `chats`, con `updated` y `motivo`
 * por chat. Un gateway anterior envía un solo chat (HistoryChatStateRequest) y sigue recibiendo `{ updated, motivo }`.
 */
export const HISTORY_CHAT_STATE_BATCH_MAX = 100;

export const HistoryChatStateBatchRequest = z.object({
  chats: z.array(HistoryChatStateRequest).min(1).max(HISTORY_CHAT_STATE_BATCH_MAX),
});
export type HistoryChatStateBatchRequest = z.infer<typeof HistoryChatStateBatchRequest>;

/** Resultado de un chat del lote, en el mismo orden que la petición. */
export const HistoryChatStateBatchItem = z.object({
  chatJid: z.string().min(1),
  updated: z.boolean(),
  motivo: z.enum(HISTORY_CHAT_STATE_MOTIVOS).optional(),
});
export type HistoryChatStateBatchItem = z.infer<typeof HistoryChatStateBatchItem>;

export const HistoryChatStateBatchResponse = z.object({
  results: z.array(HistoryChatStateBatchItem),
});
export type HistoryChatStateBatchResponse = z.infer<typeof HistoryChatStateBatchResponse>;

/**
 * Reconciliación cola ↔ base (docs/ux-review, pieza C). El gateway pregunta por cada chat completo:
 * ¿existen en la base sus dos anclas (el mensaje más antiguo y el más reciente que importó) y cuántos
 * mensajes tiene la conversación? Solo lectura. `expectedMessages` = mensajes de ese chat que el gateway
 * ya dio por importados.
 */
export const HistoryVerifyChat = z.object({
  chatJid: z.string().min(1),
  oldestProviderId: z.string().min(1).nullable(),
  newestProviderId: z.string().min(1).nullable(),
  expectedMessages: z.number().int().nonnegative(),
});
export type HistoryVerifyChat = z.infer<typeof HistoryVerifyChat>;

export const HistoryVerifyRequest = z.object({
  chats: z.array(HistoryVerifyChat).min(1).max(500),
});
export type HistoryVerifyRequest = z.infer<typeof HistoryVerifyRequest>;

export const HistoryVerifyResult = z.object({
  chatJid: z.string().min(1),
  conversationFound: z.boolean(),
  messageCount: z.number().int().nonnegative(),
  oldestFound: z.boolean(),
  newestFound: z.boolean(),
});
export type HistoryVerifyResult = z.infer<typeof HistoryVerifyResult>;

export const HistoryVerifyResponse = z.object({
  results: z.array(HistoryVerifyResult),
});
export type HistoryVerifyResponse = z.infer<typeof HistoryVerifyResponse>;

/**
 * Ancla inferior de un chat (resincronización tras un apagón, D115): el último mensaje de la conversación del
 * chat con `providerMessageId` no nulo. `chatKey` es el JID del chat (conversations.chat_jid). Solo lectura.
 */
export const HistoryAnchor = z.object({
  chatKey: z.string().min(1),
  providerMessageId: z.string().min(1),
  occurredAt: z.string().datetime(),
});
export type HistoryAnchor = z.infer<typeof HistoryAnchor>;

/** Respuesta de `GET /api/gateway/history/anclas`: una ancla por conversación del canal que tenga mensajes con id de WhatsApp. */
export const HistoryAnchorsResponse = z.object({
  anclas: z.array(HistoryAnchor),
});
export type HistoryAnchorsResponse = z.infer<typeof HistoryAnchorsResponse>;

/**
 * Ancla superior de una ventana (recuperación manual de un rango de fechas): por conversación, el mensaje más antiguo con
 * providerMessageId no nulo y hora igual o posterior al inicio de la ventana. `fromMe` y `senderJid` (participante en
 * grupos) bastan para pedir la página anterior a WhatsApp con la clave correcta. Solo lectura.
 */
export const HistoryWindowAnchor = z.object({
  chatKey: z.string().min(1),
  providerMessageId: z.string().min(1),
  occurredAt: z.string().datetime(),
  fromMe: z.boolean(),
  senderJid: z.string().min(1).nullable(),
});
export type HistoryWindowAnchor = z.infer<typeof HistoryWindowAnchor>;

/** Respuesta de `GET /api/gateway/history/anclas-ventana?desde=<ISO>`: una ancla superior por conversación con mensajes desde `desde`. */
export const HistoryWindowAnchorsResponse = z.object({
  anclas: z.array(HistoryWindowAnchor),
});
export type HistoryWindowAnchorsResponse = z.infer<typeof HistoryWindowAnchorsResponse>;
