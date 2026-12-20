import { ORG_CARPINTERIA } from "@agency/mock";
import { nombreVisibleContacto } from "@/lib/contacto-nombre";
import type { AppContainer } from "@/lib/runtime";
import { conversationSortAt, isCustomerWindowOpen, type Conversation, type Contact, type Message } from "@agency/core";
import type { HistoryImportState, HistoryMedia } from "@agency/contracts";
import type {
  Automode,
  ContactContext,
  ConversationItem,
  MessageItem,
} from "@/components/inbox/three-column-inbox";
import { strings } from "@/lib/strings";
import type { MessageMediaView, MessageQuoteView } from "@/lib/history/view-types";
import { channelStateOf, type ChannelReading, type ChannelState } from "@/components/inbox/header-status";
import { gatewayIsOnline } from "@/app/canales/sync-policy";
import { leerEstadoBaileys } from "@/app/canales/estado-canal-lectura";
import { rutaRepoDesdeEntorno } from "@/app/canales/pairing-code";

/*
 * Campos de historial que el núcleo puede exponer en conversaciones y mensajes (docs/08 §3.3, §13.5).
 * Son opcionales: mientras el núcleo no los devuelva, la UI se comporta como antes (sin insignia de
 * historial parcial, sin separadores por fecha de historial, sin medios ni citas).
 */
type HistoryConversationFields = { historyState?: HistoryImportState | null };
type HistoryMessageFields = {
  occurredAt?: Date | null;
  quotedBody?: string | null;
  media?: HistoryMedia | null;
};

/** Organización y operador de la demo. No hay autenticación en E3-E5. */
export const DEMO_ORG_ID = ORG_CARPINTERIA.id;
export const DEMO_MEMBERSHIP_ID = "44444444-4444-4444-8444-444444444444";

/** Vista completa de la bandeja, tal como la consume la página y la API. */
export interface InboxView {
  conversations: ConversationItem[];
  /** Versión de cada conversación: el cliente la devuelve al cambiar el modo. */
  versions: Record<string, number>;
  activeConversationId: string | null;
  messages: MessageItem[];
  contact: ContactContext | null;
  /** Estado real del canal de WhatsApp de la organización (CG-03), calculado en el servidor. */
  channel: ChannelState;
}

/**
 * Lectura del canal de WhatsApp. Con base real: canales de la organización y latido del gateway
 * Baileys (misma fuente que /canales). El contenedor mock no tiene repositorio de canales: se
 * reporta "sin canal" en vez de afirmar una conexión que no se ha comprobado.
 */
/** Proveedor de cada canal de la organización (id de canal → proveedor). Vacío sin base live. */
async function channelProvidersOf(container: AppContainer, organizationId: string): Promise<Map<string, string>> {
  if (!("instance" in container) || !("gateways" in container)) return new Map();
  const channels = await container.instance.channelsOf(organizationId);
  return new Map(channels.map((c) => [c.id, c.provider]));
}

async function channelReadingOf(
  container: AppContainer,
  organizationId: string,
  now: Date,
): Promise<ChannelReading> {
  if (!("instance" in container) || !("gateways" in container)) return { hasChannel: false, gatewayOnline: null };
  const channels = await container.instance.channelsOf(organizationId);
  if (channels.length === 0) return { hasChannel: false, gatewayOnline: null };
  const baileys = channels.find((c) => c.provider === "baileys-gateway") ?? null;
  // Sin canal Baileys (p. ej. solo Cloud API) no hay latido que mirar: se reporta sin comprobar.
  if (!baileys) return { hasChannel: true, gatewayOnline: null };
  // Mismo estado único que Canales y /sources (leerEstadoBaileys → estadoDelCanal).
  const lectura = await leerEstadoBaileys({
    instance: container.instance,
    gateways: container.gateways,
    organizationId,
    channels,
    now,
    repoDir: rutaRepoDesdeEntorno(process.env),
  });
  return { hasChannel: true, gatewayOnline: lectura.entradas.estadoGateway === "online", estado: lectura.decision.estado };
}

// Respaldo en la zona del servidor; la UI muestra la hora en la zona del navegador (horaLocal).
const TIME_FORMAT = new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit" });

function timeLabel(at: Date | null): string {
  return at ? TIME_FORMAT.format(at) : "";
}

export function segmentLabel(segment: string): string {
  switch (segment) {
    case "lead":
      return strings.inbox.leads;
    case "in_progress":
      return strings.inbox.inProgress;
    case "after_sale":
      return strings.inbox.afterSale;
    case "supplier":
      return strings.inbox.suppliers;
    default:
      return strings.inbox.other;
  }
}

function mediaViewOf(media: HistoryMedia | null | undefined): MessageMediaView | null {
  if (!media) return null;
  return {
    kind: media.kind,
    mimeType: media.mimeType,
    fileName: media.fileName,
    fileSize: media.fileSize,
    objectKey: media.objectKey,
    voiceNote: media.voiceNote,
    unavailableReason: media.unavailableReason,
  };
}

function toMessageItem(m: Message): MessageItem {
  const ext = m as Message & HistoryMessageFields;
  const author: MessageItem["author"] =
    m.direction === "inbound" ? "contact" : m.authorType === "ai" ? "ai" : m.authorType === "system" ? "system" : "human";
  const media = mediaViewOf(ext.media);
  // Con medio, el texto de la burbuja es la leyenda (caption), igual que en WhatsApp.
  const base: MessageItem = {
    id: m.id,
    author,
    text: m.body ?? "",
    time: timeLabel(m.createdAt),
    occurredAt: (ext.occurredAt ?? m.createdAt).toISOString(),
  };
  if (ext.quotedBody !== undefined) {
    const quote: MessageQuoteView = { text: ext.quotedBody };
    base.quote = quote;
  }
  if (media) base.media = media;
  if (m.direction === "outbound") base.status = m.status as MessageItem["status"];
  return base;
}

/**
 * Motivo de la intervención de la IA (CG-11). El dominio guarda `automodeReason = "escalation"`
 * cuando la IA escala; otros valores son texto libre del operador y no son motivo de la IA.
 */
export function aiReasonOf(automodeReason: string | null): "escalated" | null {
  return automodeReason === "escalation" ? "escalated" : null;
}

/** Instante de un mensaje para ordenarlo: fecha original si existe, si no la de creación. */
function instanteDe(m: Message): number {
  return (m.occurredAt ?? m.createdAt).getTime();
}

/**
 * Vista previa: el mensaje más reciente por tiempo (no por `seq`, que puede no seguir al reloj
 * cuando llega historial o un entrante con fecha anterior). `seq` solo desempata.
 */
export function previewOf(messages: Message[]): string {
  let last: Message | undefined;
  for (const m of messages) {
    if (!last) {
      last = m;
      continue;
    }
    const diff = instanteDe(m) - instanteDe(last);
    if (diff > 0 || (diff === 0 && m.seq > last.seq)) last = m;
  }
  return last?.body ?? "";
}

/**
 * Orden de la bandeja: el contrato de ConversationRepository (conversationSortAt desc, luego id desc). Sin último
 * mensaje, la clave es la creación: la conversación no se manda al final. La vista no usa otra clave que el repositorio.
 */
export function ordenarBandeja<T extends Pick<Conversation, "id" | "lastMessageAt" | "createdAt">>(
  conversations: readonly T[],
): T[] {
  return [...conversations].sort((a, b) => {
    const porFecha = conversationSortAt(b).getTime() - conversationSortAt(a).getTime();
    if (porFecha !== 0) return porFecha;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

/**
 * Lee la bandeja del contenedor. Sin `conversationId` se abre la conversación más reciente.
 * Los borradores pendientes de la IA se muestran como mensajes con `draftStatus`.
 */
export async function buildInboxView(
  container: AppContainer,
  conversationId: string | null,
  organizationId: string = DEMO_ORG_ID,
): Promise<InboxView> {
  const now = container.clock.now();
  const channel = channelStateOf(await channelReadingOf(container, organizationId, now));
  const conversations = ordenarBandeja(await container.conversations.listByOrganization(organizationId));
  const conflicts = new Set((await container.findAutomodeConflicts()).map((c) => c.conversationId));
  const providerOfChannel = await channelProvidersOf(container, organizationId);

  const items: ConversationItem[] = [];
  const versions: Record<string, number> = {};
  for (const conv of conversations) {
    const contact = conv.contactId ? await container.contacts.findById(conv.contactId, organizationId) : null;
    const msgs = await container.messages.findByConversation(conv.id, organizationId);
    versions[conv.id] = conv.version;
    items.push({
      id: conv.id,
      // Sin contacto, la bandeja no muestra nada: nunca el identificador interno de la conversación.
      contactName: contact ? nombreVisibleContacto(contact) : "",
      contactSegment: contact?.segment ?? "other",
      preview: previewOf(msgs),
      time: timeLabel(conv.lastMessageAt),
      lastMessageAt: conv.lastMessageAt ? conv.lastMessageAt.toISOString() : null,
      unreadCount: conv.unreadCount,
      automode: conv.automode as Automode,
      status: conv.status,
      // baileys-gateway no tiene ventana de 24 h: el compositor queda abierto (domain.ts).
      windowStatus: isCustomerWindowOpen(conv.lastInboundAt, now, providerOfChannel.get(conv.channelId) ?? null)
        ? "open"
        : "closed",
      assignedToMe: conv.assigneeMembershipId !== null,
      automodeConflict: conflicts.has(conv.id),
      historyState: (conv as Conversation & HistoryConversationFields).historyState ?? undefined,
      aiReason: aiReasonOf(conv.automodeReason),
    });
  }

  const activeId = conversationId ?? items[0]?.id ?? null;
  if (!activeId) return { conversations: items, versions, activeConversationId: null, messages: [], contact: null, channel };

  const active = conversations.find((c) => c.id === activeId) ?? null;
  if (!active) return { conversations: items, versions, activeConversationId: null, messages: [], contact: null, channel };

  const messages = (await container.messages.findByConversation(active.id, organizationId)).map(toMessageItem);
  const drafts = await container.aiDrafts.listByConversation(active.id, organizationId);
  for (const draft of drafts.filter((d) => d.status === "pending")) {
    messages.push({
      id: draft.id,
      author: "ai",
      text: draft.body,
      time: timeLabel(draft.createdAt),
      draftStatus: "pending",
    });
  }

  return {
    conversations: items,
    versions,
    activeConversationId: active.id,
    messages,
    contact: await contactContext(container, active, organizationId),
    channel,
  };
}

async function contactContext(
  container: AppContainer,
  conv: Conversation,
  organizationId: string,
): Promise<ContactContext | null> {
  if (!conv.contactId) return null;
  const contact: Contact | null = await container.contacts.findById(conv.contactId, organizationId);
  if (!contact) return null;
  const stage = contact.stageId
    ? (await container.pipelineStages.listByOrganization(organizationId)).find((s) => s.id === contact.stageId)
    : undefined;
  const project = contact.projectId
    ? (await container.projects.listByOrganization(organizationId)).find((p) => p.id === contact.projectId)
    : undefined;
  return {
    id: contact.id,
    name: nombreVisibleContacto(contact),
    phone: contact.phoneE164,
    email: contact.email,
    segment: segmentLabel(contact.segment),
    stage: stage?.name ?? null,
    project: project?.name ?? null,
    tags: contact.tags,
    notes: contact.notesPinned,
  };
}
