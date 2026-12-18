import { ORG_CARPINTERIA } from "@agency/mock";
import { nombreVisibleContacto } from "@/lib/contacto-nombre";
import type { AppContainer } from "@/lib/runtime";
import { isCustomerWindowOpen, type Conversation, type Contact, type Message } from "@agency/core";
import type { HistoryImportState, HistoryMedia } from "@agency/contracts";
import type {
  Automode,
  ContactContext,
  ConversationItem,
  MessageItem,
} from "@/components/inbox/three-column-inbox";
import { strings } from "@/lib/strings";
import type { MessageMediaView, MessageQuoteView } from "@/lib/history/view-types";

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
}

const TIME_FORMAT = new Intl.DateTimeFormat("es-ES", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Madrid",
});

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

function previewOf(messages: Message[]): string {
  const last = messages.at(-1);
  return last?.body ?? "";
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
  const conversations = (await container.conversations.listByOrganization(organizationId)).sort(
    (a, b) => (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0),
  );
  const conflicts = new Set((await container.findAutomodeConflicts()).map((c) => c.conversationId));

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
      unreadCount: conv.unreadCount,
      automode: conv.automode as Automode,
      status: conv.status,
      windowStatus: isCustomerWindowOpen(conv.lastInboundAt, now) ? "open" : "closed",
      assignedToMe: conv.assigneeMembershipId !== null,
      automodeConflict: conflicts.has(conv.id),
      historyState: (conv as Conversation & HistoryConversationFields).historyState ?? undefined,
    });
  }

  const activeId = conversationId ?? items[0]?.id ?? null;
  if (!activeId) return { conversations: items, versions, activeConversationId: null, messages: [], contact: null };

  const active = conversations.find((c) => c.id === activeId) ?? null;
  if (!active) return { conversations: items, versions, activeConversationId: null, messages: [], contact: null };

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
