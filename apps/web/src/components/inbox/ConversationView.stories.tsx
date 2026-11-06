import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { ConversationView } from "./conversation-view";
import type { MessageItem } from "./three-column-inbox";
import { storyContact, storyContactMessage, storyConversation } from "./story-fixtures";

const handlers = {
  onSendMessage: () => {},
  onRetryMessage: () => {},
  onDraftDecision: () => {},
  onToggleAutomode: () => {},
  onAssign: () => {},
  onDismissConflict: () => {},
};

const meta: Meta<typeof ConversationView> = {
  title: "Inbox/ConversationView",
  component: ConversationView,
  tags: ["autodocs"],
  args: {
    ...handlers,
    conversation: storyConversation,
    messages: [storyContactMessage],
    contactName: storyContact.name,
    contactPhone: storyContact.phone,
    contactSegment: storyContact.segment,
  },
};

export default meta;
type Story = StoryObj<typeof ConversationView>;

const outgoing = (status: MessageItem["status"], text = "El precio es 450 EUR."): MessageItem => ({
  id: `out-${status}`,
  author: "human",
  text,
  time: "10:12",
  status,
});

/** Ventana de 24 h cerrada: composer deshabilitado y solo plantillas. */
export const VentanaCerrada: Story = {
  args: {
    conversation: { ...storyConversation, windowStatus: "closed" },
  },
};

/** Envío en curso. */
export const EnvioEnCurso: Story = {
  args: { messages: [storyContactMessage, outgoing("sending")] },
};

/** Envío confirmado. */
export const Enviado: Story = {
  args: { messages: [storyContactMessage, outgoing("sent")] },
};

/** Envío fallido, con reintento visible. */
export const Fallido: Story = {
  args: { messages: [storyContactMessage, outgoing("failed")] },
};

/** Resultado desconocido: no se reenvía sin comprobar. */
export const Desconocido: Story = {
  args: { messages: [storyContactMessage, outgoing("unknown")] },
};

/** Borrador de la IA pendiente de aprobación. */
export const BorradorPendiente: Story = {
  args: {
    messages: [
      storyContactMessage,
      {
        id: "draft-1",
        author: "ai",
        text: "El precio de la mesa de roble es 450 EUR. ¿Le envío el presupuesto?",
        time: "10:05",
        draftStatus: "pending",
      },
    ],
  },
};

/** La IA está escribiendo: indicador con el paso actual. */
export const IAEscribiendo: Story = {
  args: {
    messages: [
      storyContactMessage,
      { id: "ai-step", author: "ai", text: "", time: "10:05", aiStep: "generator" },
    ],
  },
};

/** Conflicto de automode: la IA tenía un envío en curso cuando un agente tomó la conversación. */
export const ConflictoAutomode: Story = {
  args: {
    conversation: { ...storyConversation, automode: "HUMAN", automodeConflict: true },
    messages: [storyContactMessage, outgoing("sent", "Hola, soy Ana del equipo.")],
  },
};
