import type { Meta, StoryObj } from "@storybook/react";
import { ConversationView } from "@/components/inbox/conversation-view";
import type {
  ConversationItem,
  MessageItem,
  ContactContext,
} from "@/components/inbox/three-column-inbox";

const meta: Meta<typeof ConversationView> = {
  title: "Inbox/ConversationView",
  component: ConversationView,
  tags: ["autodocs"],
};

export default meta;
type Story = StoryObj<typeof ConversationView>;

const baseConversation: ConversationItem = {
  id: "conv-1",
  contactName: "Lucía Martínez",
  contactSegment: "lead",
  preview: "Hola",
  time: "10:30",
  unreadCount: 0,
  automode: "AI_ON",
  status: "open",
  windowStatus: "open",
};

const baseContact: ContactContext = {
  id: "c-1",
  name: "Lucía Martínez",
  phone: "+34600000001",
  email: "lucia@example.com",
  segment: "lead",
  stage: "Lead",
  project: null,
  tags: ["lead", "muebles"],
  notes: null,
};

const baseMessages: MessageItem[] = [
  {
    id: "msg-1",
    author: "contact",
    text: "Hola, ¿cuánto cuesta una mesa de roble?",
    time: "10:00",
  },
  {
    id: "msg-2",
    author: "ai",
    text: "El precio de la mesa de roble es 450 EUR.",
    time: "10:05",
    status: "sent",
  },
];

export const EnvioEnCurso: Story = {
  args: {
    conversation: { ...baseConversation },
    messages: [
      ...baseMessages,
      { id: "msg-3", author: "ai", text: "Enviando respuesta...", time: "10:10", status: "sending" },
    ],
    contact: baseContact,
    onSendMessage: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};

export const Enviado: Story = {
  args: {
    conversation: { ...baseConversation },
    messages: [
      ...baseMessages,
      { id: "msg-3", author: "ai", text: "Mensaje enviado correctamente.", time: "10:10", status: "sent" },
    ],
    contact: baseContact,
    onSendMessage: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};

export const Fallido: Story = {
  args: {
    conversation: { ...baseConversation },
    messages: [
      ...baseMessages,
      { id: "msg-3", author: "ai", text: "Error al enviar el mensaje.", time: "10:10", status: "failed" },
    ],
    contact: baseContact,
    onSendMessage: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};

export const Desconocido: Story = {
  args: {
    conversation: { ...baseConversation },
    messages: [
      ...baseMessages,
      { id: "msg-3", author: "ai", text: "Resultado desconocido del envío.", time: "10:10", status: "unknown" },
    ],
    contact: baseContact,
    onSendMessage: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};

export const BorradorPendiente: Story = {
  args: {
    conversation: { ...baseConversation, automode: "AI_ON" },
    messages: [
      ...baseMessages,
      { id: "msg-3", author: "ai", text: "Borrador de respuesta pendiente de aprobación.", time: "10:10" },
    ],
    contact: baseContact,
    onSendMessage: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};

export const IAEscribiendo: Story = {
  args: {
    conversation: { ...baseConversation },
    messages: [
      ...baseMessages,
      { id: "msg-3", author: "ai", text: "", time: "10:10", aiStep: "generator" },
    ],
    contact: baseContact,
    onSendMessage: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};

export const ConflictoAutomode: Story = {
  args: {
    conversation: { ...baseConversation, automode: "HUMAN" },
    messages: [
      ...baseMessages,
      { id: "msg-3", author: "human", text: "Respuesta del agente humano.", time: "10:10", status: "sent" },
    ],
    contact: baseContact,
    onSendMessage: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};

export const VentanaCerrada: Story = {
  args: {
    conversation: { ...baseConversation, windowStatus: "closed" },
    messages: baseMessages,
    contact: baseContact,
    onSendMessage: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};
