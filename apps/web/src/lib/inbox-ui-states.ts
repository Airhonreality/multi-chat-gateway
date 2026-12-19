import type { ConversationItem, MessageItem } from "@/components/inbox/three-column-inbox";
import type { InboxView } from "@/lib/inbox-view";

/**
 * Estados que solo existen en la interfaz: no son escenarios de datos. Se activan con
 * ?ui=<valor> y no cambian nada del contenedor. Los escenarios de datos (MOCK_SCENARIO)
 * son otra cosa y se fijan al arrancar el servidor.
 */
export const UI_STATES = ["cargando", "error", "desconectado", "volumen", "ia-escribiendo"] as const;
export type UiState = "ninguno" | (typeof UI_STATES)[number];

export function parseUiState(raw: string | string[] | undefined): UiState {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return (UI_STATES as readonly string[]).includes(value ?? "") ? (value as UiState) : "ninguno";
}

const VOLUME_CONVERSATIONS = 500;
const FIRST_NAMES = ["Ana", "Luis", "Marta", "Pablo", "Sofía", "Javier", "Lucía", "Diego"];
const LAST_NAMES = ["García", "López", "Sánchez", "Ruiz", "Fernández", "Gómez", "Torres", "Díaz"];

/** 500 conversaciones sintéticas para probar la lista virtualizada. Solo UI. */
function volumeView(channel: InboxView["channel"]): InboxView {
  const conversations: ConversationItem[] = [];
  const versions: Record<string, number> = {};
  for (let i = 0; i < VOLUME_CONVERSATIONS; i++) {
    const id = `vol-${String(i).padStart(4, "0")}`;
    conversations.push({
      id,
      contactName: `${FIRST_NAMES[i % FIRST_NAMES.length]} ${LAST_NAMES[(i * 7) % LAST_NAMES.length]} ${i + 1}`,
      contactSegment: "lead",
      preview: `Mensaje de prueba ${i + 1}`,
      time: "08:00",
      unreadCount: i % 5 === 0 ? 1 : 0,
      automode: i % 2 === 0 ? "AI_ON" : "HUMAN",
      status: "open",
      windowStatus: "open",
    });
    versions[id] = 1;
  }
  return { conversations, versions, activeConversationId: null, messages: [], contact: null, channel };
}

/** Aplica el estado de interfaz a la vista ya construida desde el contenedor. */
export function applyUiState(view: InboxView, ui: UiState): InboxView {
  if (ui === "volumen") return volumeView(view.channel);
  if (ui === "ia-escribiendo" && view.activeConversationId) {
    const step: MessageItem = { id: "ui-ai-step", author: "ai", text: "", time: "", aiStep: "generator" };
    return { ...view, messages: [...view.messages, step] };
  }
  return view;
}
