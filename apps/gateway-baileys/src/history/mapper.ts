import {
  extractMessageContent,
  getContentType,
  normalizeMessageContent,
  WAMessageStubType,
  type WAMessage,
} from "@whiskeysockets/baileys";
import type { HistoryContent, HistoryEventV2, HistoryMedia, HistoryMediaKind } from "@agency/contracts";
import { esNombreReal } from "@agency/core/src/identity";
import { segundosDeMensaje } from "../message-time";

/**
 * Traduce un WAMessage de Baileys a HistoryEventV2 (plan §4). Es pura: no toca red ni base de datos.
 *
 * Decisiones:
 * - Reacciones: se omiten. El contrato no tiene campo de reacciones y no se modifica aquí.
 * - Votos de encuesta, actualizaciones de estado y claves de cifrado: se omiten (no son mensajes visibles).
 * - Revocación (protocolMessage REVOKE): evento sobre el mensaje original con `deletedAt`; el contenido
 *   es un aviso de sistema. El núcleo debe aplicar solo `deletedAt` al mensaje existente.
 * - Edición (protocolMessage MESSAGE_EDIT): evento sobre el mensaje original con `editedAt` y el contenido nuevo.
 * - Medios: si hay que descargarlos, `needsMedia = true` y `objectKey` queda null hasta que el worker lo suba.
 */

/** Límite de texto del contrato (HistoryContent.text). */
const MAX_TEXT_LENGTH = 65_536;

export interface MapContext {
  organizationId: string;
  channelId: string;
  origin: "history" | "realtime";
  /**
   * Momento de recepción en ms (reloj del servicio). Solo lo usa el origen realtime para un mensaje sin hora válida: el
   * evento lleva esa hora. En historial no se usa: un mensaje sin hora no se importa (D69).
   */
  recepcionMs?: number;
  /**
   * Nombre de chat ya resuelto (agenda, nombre de chat o pushName) con su rango y su marca (DP2), o null. `marcaEvento` es
   * el tiempo del evento en ms; null si el evento no trae tiempo (el llamador usa el momento de recepción).
   */
  chatName: (jid: string, marcaEvento: number | null) => { texto: string; rango: number; marca: number } | null;
}

export type MapResult =
  | {
      status: "ok";
      event: HistoryEventV2;
      /** Variante para la clave natural: "msg", "revoke" o "edit:<ts>". */
      variant: string;
      /** true si el medio debe pasar por la cola de medios (descarga o reenvío). Todo medio propio lo necesita. */
      needsMedia: boolean;
    }
  | {
      status: "skipped";
      /** "hora_invalida": el mensaje de historial no trae hora válida; no se importa ni se fecha (D69). Va a la cuarentena sin_hora (D71). */
      reason: "sin_identificador" | "estado" | "reaccion" | "protocolo" | "voto" | "sistema_vacio" | "ignorado" | "hora_invalida";
    };

const IGNORED_CONTENT_KEYS = new Set([
  "messageContextInfo",
  "senderKeyDistributionMessage",
  "reactionMessage",
  "encReactionMessage",
  "pollUpdateMessage",
  "encEventResponseMessage",
  "keepInChatMessage",
  "pinInChatMessage",
  "botInvokeMessage",
]);

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  // Un Long que ha pasado por JSON (la cola guarda el WAMessage en rawJson) llega como texto numérico.
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  if (value && typeof (value as { toNumber?: unknown }).toNumber === "function") {
    const n = (value as { toNumber: () => number }).toNumber();
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Hora del mensaje en segundos (D69: el conversor único); null si WhatsApp no trae una hora válida. */
export function messageSeconds(message: WAMessage): number | null {
  return segundosDeMensaje(message.messageTimestamp);
}

/**
 * Hora del evento en segundos (D69). Sin hora válida, en vivo (realtime) toma la de recepción del servicio; en historial
 * es null: no se inventa una fecha y el mensaje no se importa.
 */
function horaDelEvento(message: WAMessage, ctx: MapContext): number | null {
  const segundos = messageSeconds(message);
  if (segundos !== null) return segundos;
  if (ctx.origin === "realtime" && ctx.recepcionMs !== undefined) return Math.floor(ctx.recepcionMs / 1000);
  return null;
}

/** Objeto del medio del mensaje (contenido desenvuelto), o null si el mensaje no tiene medio. */
function medioDelMensaje(message: WAMessage): Record<string, unknown> | null {
  const contenido = extractMessageContent(message.message ?? undefined);
  const tipo = contenido ? getContentType(contenido) : undefined;
  const media: unknown = contenido && tipo ? (contenido as Record<string, unknown>)[tipo] : undefined;
  return media && typeof media === "object" ? (media as Record<string, unknown>) : null;
}

/**
 * True si el medio tiene de dónde descargarse. Es el mismo criterio que aplica Baileys antes de pedir la descarga
 * (contenido desenvuelto, con `url` o `thumbnailDirectPath`). WhatsApp no envía esos campos en algunos medios del
 * historial, como las imágenes de "ver una vez": sin ellos no hay nada que descargar.
 */
export function tieneUrlDeDescarga(message: WAMessage): boolean {
  const media = medioDelMensaje(message);
  return media !== null && ("url" in media || "thumbnailDirectPath" in media);
}

/** True si el medio trae la clave con la que se descifra (mediaKey). Sin ella no hay descarga posible. */
export function tieneClaveDeCifrado(message: WAMessage): boolean {
  const clave = medioDelMensaje(message)?.mediaKey;
  if (clave === undefined || clave === null) return false;
  const largo = (clave as { length?: unknown }).length;
  return typeof largo === "number" ? largo > 0 : true;
}

/** Tamaño declarado del medio (fileLength), en bytes. Null si WhatsApp no lo declara. */
export function tamanoDeclarado(message: WAMessage): number | null {
  const size = toNumber(medioDelMensaje(message)?.fileLength);
  return size !== null && Number.isInteger(size) && size >= 0 ? size : null;
}

/** Segundos de WhatsApp a ISO 8601. */
function toIso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function mediaBase(
  kind: HistoryMediaKind,
  mimeType: string | null | undefined,
  fileName: string | null | undefined,
  fileLength: unknown,
  caption: string | null | undefined,
  voiceNote = false,
): HistoryMedia {
  const size = toNumber(fileLength);
  return {
    kind,
    mimeType: mimeType && mimeType.length > 0 ? mimeType : "application/octet-stream",
    fileName: fileName ?? null,
    fileSize: size !== null && Number.isInteger(size) && size >= 0 ? size : null,
    sha256: null,
    objectKey: null,
    voiceNote,
    unavailableReason: null,
    caption: caption ?? null,
  };
}

function clipText(text: string): string {
  return text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text;
}

interface ContentMapping {
  content: HistoryContent;
  /** Medio pendiente de descarga (solo mensajes normales, no ediciones). */
  media: HistoryMedia | null;
}

/**
 * Contenido normalizado de Baileys. Las claves cambian según el tipo de mensaje, así que el mapper accede a ellas
 * por nombre; lo que se lee de cada submensaje se tipa en el punto donde se usa.
 */
type ContenidoCrudo = NonNullable<ReturnType<typeof normalizeMessageContent>> & Record<string, unknown>;

/** Ubicación fija o en vivo. Solo la fija trae nombre y dirección; la en vivo los lee como ausentes. */
interface UbicacionCruda {
  degreesLatitude?: number | null;
  degreesLongitude?: number | null;
  name?: string | null;
  address?: string | null;
}

/** Campos de un submensaje de medio que lee el mapper (los tipos de medio de Baileys los comparten). */
interface SubmensajeDeMedio {
  mimetype?: string | null;
  fileName?: string | null;
  fileLength?: unknown;
  caption?: string | null;
  ptt?: boolean | null;
}

/**
 * Mapea el contenido normalizado (sin envoltorios) al contrato. El tamaño no se mira aquí: un medio mayor que el
 * límite se encola igual y la cola lo decide al descargar (D42, D51).
 */
function mapContent(content: NonNullable<ReturnType<typeof normalizeMessageContent>>): ContentMapping | null {
  const c = content as ContenidoCrudo;

  if (typeof c.conversation === "string") {
    return { content: { type: "text", text: clipText(c.conversation) }, media: null };
  }
  if (c.extendedTextMessage && typeof c.extendedTextMessage.text === "string") {
    return { content: { type: "text", text: clipText(c.extendedTextMessage.text) }, media: null };
  }

  // ptvMessage (vídeo circular) es medio como los demás tipos (I-F4).
  const mediaSpec: Array<{ key: string; kind: HistoryMediaKind }> = [
    { key: "imageMessage", kind: "image" },
    { key: "videoMessage", kind: "video" },
    { key: "ptvMessage", kind: "video" },
    { key: "audioMessage", kind: "audio" },
    { key: "documentMessage", kind: "document" },
    { key: "stickerMessage", kind: "sticker" },
  ];
  for (const spec of mediaSpec) {
    const m = c[spec.key] as SubmensajeDeMedio | null | undefined;
    if (!m) continue;
    const media = mediaBase(
      spec.kind,
      m.mimetype,
      spec.kind === "document" ? (m.fileName ?? null) : null,
      m.fileLength,
      m.caption ?? null,
      spec.kind === "audio" && m.ptt === true,
    );
    return { content: { type: "media", media }, media };
  }

  const location = (c.locationMessage ?? c.liveLocationMessage) as UbicacionCruda | null | undefined;
  if (location && typeof location.degreesLatitude === "number" && typeof location.degreesLongitude === "number") {
    return {
      content: {
        type: "location",
        lat: location.degreesLatitude,
        lng: location.degreesLongitude,
        label: location.name ?? location.address ?? null,
      },
      media: null,
    };
  }

  if (c.contactMessage) {
    return {
      content: {
        type: "contact",
        displayName: c.contactMessage.displayName ?? "",
        vcard: c.contactMessage.vcard ?? null,
      },
      media: null,
    };
  }
  if (c.contactsArrayMessage) {
    const contacts = (c.contactsArrayMessage.contacts ?? []) as Array<{ vcard?: string | null }>;
    const vcards = contacts.map((x) => x.vcard).filter((v): v is string => typeof v === "string");
    return {
      content: {
        type: "contact",
        displayName: c.contactsArrayMessage.displayName ?? "",
        vcard: vcards.length > 0 ? vcards.join("\n") : null,
      },
      media: null,
    };
  }

  // Encuestas: pollCreationMessage, V2, V3… (la versión cambia según el emisor).
  const pollKey = Object.keys(c).find((k) => k.startsWith("pollCreationMessage"));
  if (pollKey) {
    const poll = c[pollKey] as { name?: string | null; options?: Array<{ optionName?: string | null }> };
    const options = (poll.options ?? [])
      .map((o) => o.optionName ?? "")
      .filter((o) => o.length > 0)
      .slice(0, 12);
    return { content: { type: "poll", question: poll.name ?? "", options }, media: null };
  }

  return null;
}

/**
 * Nombre del tipo de aviso. Baileys lo entrega como número (valor del enum) o como su nombre (la captura real trae
 * `GROUP_CREATE`); con el nombre, `WAMessageStubType[nombre]` devuelve el número y no el texto, por eso se trata aparte.
 */
function nombreDeAviso(stubType: unknown): string {
  if (stubType === null || stubType === undefined) return "aviso";
  if (typeof stubType === "string") return stubType.toLowerCase();
  const nombre = WAMessageStubType[stubType as number];
  return (typeof nombre === "string" ? nombre : `tipo_${String(stubType)}`).toLowerCase();
}

function systemText(stubType: unknown, params: string[] | null | undefined): string {
  const detail = params && params.length > 0 ? `: ${params.join(", ")}` : "";
  return `Aviso de sistema (${nombreDeAviso(stubType)})${detail}`;
}

/** Ids de chat: grupos terminan en @g.us. El resto se trata como contacto individual. */
function chatKindOf(jid: string): "group" | "individual" {
  return jid.endsWith("@g.us") ? "group" : "individual";
}

export function mapWAMessage(message: WAMessage, ctx: MapContext): MapResult {
  const key = message.key;
  const id = key.id ?? null;
  const jid = key.remoteJid ?? null;
  if (!id || !jid) return { status: "skipped", reason: "sin_identificador" };
  if (jid === "status@broadcast") return { status: "skipped", reason: "estado" };

  const fromMe = key.fromMe === true;
  const kind = chatKindOf(jid);
  const seconds = horaDelEvento(message, ctx);
  // Sin hora válida no hay fecha que dar: en historial el mensaje no se importa ni se fecha (D69). Es una incidencia de hora
  // (D71, cuarentena) solo si el mensaje se importaría: se clasifica con origen realtime y una hora de referencia (la hora
  // solo llega al evento, que aquí se descarta). Así una reacción o un protocolo sin hora se omite por su motivo propio.
  if (seconds === null) {
    const clasificado = mapWAMessage(message, { ...ctx, origin: "realtime", recepcionMs: 0 });
    return clasificado.status === "ok" ? { status: "skipped", reason: "hora_invalida" } : clasificado;
  }
  const occurredAt = toIso(seconds);

  const chat = ctx.chatName(jid, seconds * 1000);
  const base = {
    schemaVersion: 2 as const,
    organizationId: ctx.organizationId,
    channelId: ctx.channelId,
    provider: "baileys-gateway" as const,
    chatJid: jid,
    chatKind: kind,
    chatDisplayName: chat?.texto ?? null,
    chatDisplayNameRango: chat?.rango ?? null,
    chatDisplayNameMarca: chat?.marca ?? null,
    chatAlternateJid: key.remoteJidAlt ?? null,
    origin: ctx.origin,
  };

  const content = normalizeMessageContent(message.message ?? undefined);

  // Aviso de sistema sin contenido (grupo creado, cambio de participantes…).
  if (!content) {
    if (message.messageStubType === undefined || message.messageStubType === null) {
      return { status: "skipped", reason: "sistema_vacio" };
    }
    const text = systemText(message.messageStubType, message.messageStubParameters);
    return {
      status: "ok",
      variant: "msg",
      needsMedia: false,
      event: {
        ...base,
        providerMessageId: id,
        direction: fromMe ? "outbound" : "inbound",
        senderJid: fromMe ? null : kind === "group" ? (key.participant ?? null) : jid,
        senderDisplayName: null,
        occurredAt,
        quotedProviderMessageId: null,
        editedAt: null,
        deletedAt: null,
        content: { type: "system", text },
      },
    };
  }

  const c = content as ContenidoCrudo;

  // Protocolo: revocaciones y ediciones aplican sobre el mensaje original; el resto se omite.
  if (c.protocolMessage) {
    const proto = c.protocolMessage as {
      type?: number | null;
      key?: { id?: string | null; fromMe?: boolean | null; remoteJid?: string | null } | null;
      editedMessage?: unknown;
    };
    const targetId = proto.key?.id ?? null;
    if (!targetId) return { status: "skipped", reason: "protocolo" };
    const targetDirection = proto.key?.fromMe ? "outbound" : "inbound";
    // El protocolo se ubica en el chat de su mensaje objetivo (WhatsApp envía su remoteJid). Si la
    // clave exterior y el objetivo difieren, usar el del objetivo evita duplicar el mensaje en otro chat.
    const targetJid = proto.key?.remoteJid ?? jid;
    const common = {
      ...base,
      chatJid: targetJid,
      chatKind: chatKindOf(targetJid),
      // El alias pertenece al chat de la clave exterior: si el protocolo apunta a otro chat, no se aplica.
      chatAlternateJid: targetJid === jid ? base.chatAlternateJid : null,
      providerMessageId: targetId,
      direction: targetDirection as "inbound" | "outbound",
      senderJid: null,
      senderDisplayName: null,
      occurredAt,
      quotedProviderMessageId: null,
    };

    if (proto.type === 0) {
      // REVOKE
      return {
        status: "ok",
        variant: "revoke",
        needsMedia: false,
        event: {
          ...common,
          editedAt: null,
          deletedAt: occurredAt,
          content: { type: "system", text: "Mensaje eliminado" },
        },
      };
    }

    if (proto.type === 14 && proto.editedMessage) {
      // MESSAGE_EDIT
      const edited = normalizeMessageContent(proto.editedMessage as Parameters<typeof normalizeMessageContent>[0]);
      const mapped = edited ? mapContent(edited) : null;
      if (!mapped) return { status: "skipped", reason: "protocolo" };
      // Los medios de una edición no se descargan: se conserva el aviso de no disponible.
      const editedContent: HistoryContent =
        mapped.content.type === "media"
          ? { type: "media", media: { ...mapped.content.media, unavailableReason: "edicion_sin_descarga" } }
          : mapped.content;
      return {
        status: "ok",
        variant: `edit:${seconds}`,
        needsMedia: false,
        event: { ...common, editedAt: occurredAt, deletedAt: null, content: editedContent },
      };
    }

    return { status: "skipped", reason: "protocolo" };
  }

  const type = getContentType(content);
  if (c.reactionMessage || c.encReactionMessage) return { status: "skipped", reason: "reaccion" };
  if (type && IGNORED_CONTENT_KEYS.has(type)) {
    return { status: "skipped", reason: type === "pollUpdateMessage" ? "voto" : "ignorado" };
  }

  const mapped = mapContent(content);

  const common = {
    ...base,
    providerMessageId: id,
    direction: (fromMe ? "outbound" : "inbound") as "inbound" | "outbound",
    senderJid: fromMe ? null : kind === "group" ? (key.participant ?? null) : jid,
    // El pushName solo es nombre si lo es (ver esNombreReal): un handle o un número no se muestra como remitente.
    senderDisplayName: fromMe || !esNombreReal(message.pushName) ? null : (message.pushName ?? null),
    occurredAt,
    quotedProviderMessageId: mediaContextStanza(c),
    editedAt: null,
    deletedAt: null,
  };

  if (!mapped) {
    return {
      status: "ok",
      variant: "msg",
      needsMedia: false,
      event: { ...common, content: { type: "unsupported", rawType: type ?? "desconocido" } },
    };
  }

  return {
    status: "ok",
    variant: "msg",
    needsMedia: mapped.media !== null && mapped.media.unavailableReason === null,
    event: { ...common, content: mapped.content },
  };
}

/** Id citado en cualquier tipo de mensaje que lleve contextInfo (imagen citada, audio citado…). */
function mediaContextStanza(c: ContenidoCrudo): string | null {
  for (const value of Object.values(c)) {
    const stanza = (value as { contextInfo?: { stanzaId?: string | null } } | null)?.contextInfo?.stanzaId;
    if (typeof stanza === "string" && stanza.length > 0) return stanza;
  }
  return null;
}
