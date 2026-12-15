import type { ContactRepository, ConversationRepository, MessageRepository, UseCaseResult } from "../application";
import type { Clock } from "../ports";
import { err, ok } from "../ports";
import type { Conversation, Message } from "../domain";
import { transcriptionForExport } from "../transcription/state";

/* ------------------------------------------------------------------ */
/*  Exportar conversaciones para entrenar un agente (coloquial)       */
/* ------------------------------------------------------------------ */

export type ExportFormat = "json" | "txt";

export interface ExportConversationsInput {
  organizationId: string;
  /** "all" = todas las conversaciones de la organización; o una lista de ids elegidos. */
  conversationIds: string[] | "all";
  format: ExportFormat;
  /** Zona horaria IANA del operador (p. ej. "America/Bogota"). Sin valor se usa la del servidor. */
  timeZone?: string;
}

export interface ExportConversationsOutput {
  filename: string;
  mimeType: string;
  content: string;
  /** Conversaciones con al menos un mensaje exportado. */
  conversationCount: number;
  messageCount: number;
  /** Ids pedidos que no existen en la organización. No se exportan. */
  missingIds: string[];
  /** Mensajes que no se exportan, por motivo (para que el operador lo vea). */
  omitted: { emptyText: number; systemNotices: number };
}

export type ExportDeps = {
  conversations: Pick<ConversationRepository, "listByOrganization" | "findById">;
  messages: Pick<MessageRepository, "findByConversation">;
  contacts: Pick<ContactRepository, "findById">;
  clock: Clock;
};

/** Quién envió el mensaje. "operador" incluye los enviados desde el teléfono del operador. */
export type ExportSender = "contacto" | "operador" | "ia" | "sistema";

export type ExportMessageType =
  | "texto"
  | "nota_de_voz"
  | "audio"
  | "imagen"
  | "video"
  | "documento"
  | "sticker"
  | "ubicacion"
  | "contacto_compartido"
  | "encuesta"
  | "sistema"
  | "otro";

export interface ExportedMessage {
  conversacionId: string;
  contacto: string;
  /** Fecha y hora en la zona del operador. */
  fecha: string;
  hora: string;
  /** Mismo instante en UTC (ISO), por si el entrenamiento necesita el reloj original. */
  instante: string;
  enviadoPor: ExportSender;
  tipo: ExportMessageType;
  texto: string;
  /** Solo en notas de voz. Texto transcrito, o "[transcripción pendiente]" / "[transcripción fallida]" / "[audio no disponible]". Nunca se inventa. */
  transcripcion?: string;
}

const SIN_NOMBRE = "(sin nombre)";

/** Ids de conversación no válidos se rechazan antes de consultar la base (UUID v1-v5 o similar). */
const ID_PATTERN = /^[0-9a-zA-Z-]{8,64}$/;

export async function exportConversations(
  input: ExportConversationsInput,
  deps: ExportDeps,
): Promise<UseCaseResult<ExportConversationsOutput>> {
  if (input.format !== "json" && input.format !== "txt") {
    return err({ code: "INVALID_INPUT", message: "El formato debe ser JSON o TXT" });
  }
  const zone = resolveTimeZone(input.timeZone);
  if (!zone) return err({ code: "INVALID_INPUT", message: "Zona horaria no válida" });

  let conversations: Conversation[] = [];
  const missingIds: string[] = [];
  if (input.conversationIds === "all") {
    conversations = await deps.conversations.listByOrganization(input.organizationId);
  } else {
    if (input.conversationIds.length === 0) {
      return err({ code: "INVALID_INPUT", message: "Elige al menos una conversación" });
    }
    if (input.conversationIds.some((id) => !ID_PATTERN.test(id))) {
      return err({ code: "INVALID_INPUT", message: "Hay un identificador de conversación no válido" });
    }
    const unique = [...new Set(input.conversationIds)];
    for (const id of unique) {
      const conv = await deps.conversations.findById(id, input.organizationId);
      if (conv) conversations.push(conv);
      else missingIds.push(id);
    }
  }

  const exported: ExportedMessage[] = [];
  const porConversacion: Array<{ nombre: string; id: string; mensajes: ExportedMessage[] }> = [];
  const omitted = { emptyText: 0, systemNotices: 0 };
  for (const conv of conversations) {
    const contact = conv.contactId ? await deps.contacts.findById(conv.contactId, input.organizationId) : null;
    const contacto = contact?.displayName ?? SIN_NOMBRE;
    const mensajes: ExportedMessage[] = [];
    const ordenados = (await deps.messages.findByConversation(conv.id, input.organizationId))
      .filter((m) => !(m as Message & { deletedAt?: Date | null }).deletedAt)
      .sort(porInstante);
    for (const m of ordenados) {
      const exportado = toExported(m, conv.id, contacto, zone);
      // Avisos del protocolo de WhatsApp y textos vacíos no son conversación: no se exportan.
      if (exportado.tipo === "sistema") omitted.systemNotices += 1;
      else if ((exportado.tipo === "texto" || exportado.tipo === "otro") && exportado.texto.trim() === "") omitted.emptyText += 1;
      else mensajes.push(exportado);
    }
    if (mensajes.length === 0) continue;
    porConversacion.push({ nombre: contacto, id: conv.id, mensajes });
    exported.push(...mensajes);
  }

  const now = deps.clock.now();
  const fechaArchivo = formatParts(now, zone).fecha;
  const generadoEn = now.toISOString();
  const base = {
    conversationCount: porConversacion.length,
    messageCount: exported.length,
    missingIds,
    omitted,
  };

  if (input.format === "json") {
    const documento = {
      formato: "exportacion-conversaciones",
      version: 1,
      generadoEn,
      zonaHoraria: zone,
      conversaciones: base.conversationCount,
      mensajesOmitidos: base.omitted,
      mensajes: exported,
    };
    return ok({
      ...base,
      filename: `exportacion-conversaciones-${fechaArchivo}.json`,
      mimeType: "application/json; charset=utf-8",
      content: JSON.stringify(documento, null, 2),
    });
  }

  return ok({
    ...base,
    filename: `exportacion-conversaciones-${fechaArchivo}.txt`,
    mimeType: "text/plain; charset=utf-8",
    content: toTxt(porConversacion, zone, generadoEn, base.messageCount, base.omitted),
  });
}

/* ------------------------------------------------------------------ */
/*  Mensajes                                                           */
/* ------------------------------------------------------------------ */

function instanteDe(m: Message): number {
  return (m.occurredAt ?? m.createdAt).getTime();
}

/** Orden cronológico real; `seq` solo desempata (igual que la vista previa de la bandeja). */
function porInstante(a: Message, b: Message): number {
  return instanteDe(a) - instanteDe(b) || a.seq - b.seq;
}

function senderOf(m: Message): ExportSender {
  if (m.direction === "inbound") return "contacto";
  if (m.authorType === "ai") return "ia";
  if (m.authorType === "system") return "sistema";
  return "operador";
}

type Dict = Record<string, unknown>;

function asDict(value: unknown): Dict {
  return value && typeof value === "object" ? (value as Dict) : {};
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Tipo del mensaje a partir de su contenido (historial: `media.kind`; tiempo real: `kind`). */
function tipoDe(m: Pick<Message, "contentType" | "content">): ExportMessageType {
  const c = asDict(m.content);
  const media = asDict(c.media);
  const type = str(c.type);
  if (type === "media" || (type === null && (media.kind || c.kind))) {
    const kind = str(media.kind) ?? str(c.kind) ?? m.contentType;
    const voiceNote = media.voiceNote === true || c.voiceNote === true;
    switch (kind) {
      case "audio":
        return voiceNote ? "nota_de_voz" : "audio";
      case "image":
        return "imagen";
      case "video":
        return "video";
      case "document":
        return "documento";
      case "sticker":
        return "sticker";
      default:
        return "otro";
    }
  }
  if (type === "text") return "texto";
  if (type === "location") return "ubicacion";
  if (type === "contact") return "contacto_compartido";
  if (type === "poll") return "encuesta";
  if (type === "system") return "sistema";
  if (m.contentType === "text") return "texto";
  if (m.contentType === "audio") return "audio";
  if (m.contentType === "image") return "imagen";
  if (m.contentType === "video") return "video";
  if (m.contentType === "document") return "documento";
  if (m.contentType === "location") return "ubicacion";
  return "otro";
}

/** Texto del mensaje: cuerpo, texto del contenido o leyenda del medio. Nunca se inventa. */
function textoDe(m: Message): string {
  const c = asDict(m.content);
  const media = asDict(c.media);
  return m.body ?? str(c.text) ?? str(media.caption) ?? str(c.caption) ?? "";
}

function toExported(m: Message, conversacionId: string, contacto: string, zone: string): ExportedMessage {
  const at = m.occurredAt ?? m.createdAt;
  const { fecha, hora } = formatParts(at, zone);
  const tipo = tipoDe(m);
  const out: ExportedMessage = {
    conversacionId,
    contacto,
    fecha,
    hora,
    instante: at.toISOString(),
    enviadoPor: senderOf(m),
    tipo,
    texto: textoDe(m),
  };
  if (tipo === "nota_de_voz") {
    const c = asDict(m.content);
    out.transcripcion = transcriptionForExport(c);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Fechas en la zona del operador                                     */
/* ------------------------------------------------------------------ */

/** Zona IANA válida, o la del servidor si no se indica. Null si la zona no existe. */
function resolveTimeZone(timeZone: string | undefined): string | null {
  const zone = timeZone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

function formatParts(at: Date, zone: string): { fecha: string; hora: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const v = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return {
    fecha: `${v("year")}-${v("month")}-${v("day")}`,
    hora: `${v("hour")}:${v("minute")}:${v("second")}`,
  };
}

/* ------------------------------------------------------------------ */
/*  Formato TXT (legible)                                              */
/* ------------------------------------------------------------------ */

const SENDER_LABEL: Record<ExportSender, string> = {
  contacto: "Contacto",
  operador: "Operador",
  ia: "IA",
  sistema: "Sistema",
};

const TYPE_LABEL: Record<ExportMessageType, string> = {
  texto: "texto",
  nota_de_voz: "nota de voz",
  audio: "audio",
  imagen: "imagen",
  video: "video",
  documento: "documento",
  sticker: "sticker",
  ubicacion: "ubicación",
  contacto_compartido: "contacto compartido",
  encuesta: "encuesta",
  sistema: "sistema",
  otro: "otro",
};

function toTxt(
  grupos: Array<{ nombre: string; id: string; mensajes: ExportedMessage[] }>,
  zone: string,
  generadoEn: string,
  messageCount: number,
  omitted: { emptyText: number; systemNotices: number },
): string {
  const lines: string[] = [
    "EXPORTACIÓN DE CONVERSACIONES",
    `Generado: ${generadoEn}`,
    `Zona horaria: ${zone}`,
    `Conversaciones: ${grupos.length} · Mensajes: ${messageCount}`,
    `Omitidos: ${omitted.emptyText} sin texto · ${omitted.systemNotices} avisos de sistema`,
    "",
  ];
  for (const g of grupos) {
    lines.push(`=== Conversación: ${g.nombre} (${g.id}) ===`);
    for (const m of g.mensajes) {
      const cabecera = `[${m.fecha} ${m.hora.slice(0, 5)}] ${SENDER_LABEL[m.enviadoPor]} · ${TYPE_LABEL[m.tipo]}`;
      if (m.tipo === "nota_de_voz") {
        lines.push(`${cabecera}: ${m.transcripcion ?? "[transcripción pendiente]"}`);
      } else if (m.texto === "") {
        lines.push(`${cabecera}`);
      } else {
        const [primera, ...resto] = m.texto.split("\n");
        lines.push(`${cabecera}: ${primera}`, ...resto.map((l) => `  ${l}`));
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}
