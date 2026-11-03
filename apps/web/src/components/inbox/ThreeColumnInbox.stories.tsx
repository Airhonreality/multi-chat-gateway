import type { Meta, StoryObj } from "@storybook/react";
import { ThreeColumnInbox } from "@/components/inbox/three-column-inbox";
import type { ConversationItem, MessageItem, ContactContext } from "@/components/inbox/three-column-inbox";

const meta: Meta<typeof ThreeColumnInbox> = {
  title: "Inbox/ThreeColumnInbox",
  component: ThreeColumnInbox,
  tags: ["autodocs"],
};

export default meta;
type Story = StoryObj<typeof ThreeColumnInbox>;

const conversations: ConversationItem[] = [
  {
    id: "conv-1",
    contactName: "Lucía Martínez",
    contactSegment: "lead",
    preview: "Sí, por favor envíeme el presupuesto",
    time: "10:30",
    unreadCount: 1,
    automode: "AI_ON",
    status: "open",
    windowStatus: "open",
  },
];

const messages: MessageItem[] = [
  {
    id: "msg-1",
    author: "contact",
    text: "Hola, ¿cuánto cuesta una mesa de roble?",
    time: "10:00",
  },
];

const contact: ContactContext = {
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

export const Desconectado: Story = {
  args: {
    conversations,
    activeConversationId: "conv-1",
    messages,
    contact,
    onSelectConversation: () => {},
    onSendMessage: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
    status: "disconnected",
  },
};

export const ErrorEstado: Story = {
  args: {
    conversations,
    activeConversationId: null,
    messages: [],
    contact: null,
    onSelectConversation: () => {},
    onSendMessage: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
    status: "error",
  },
};
