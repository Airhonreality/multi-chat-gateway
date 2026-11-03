import type { Meta, StoryObj } from "@storybook/react";
import { ConversationList } from "@/components/inbox/conversation-list";
import type { ConversationItem } from "@/components/inbox/three-column-inbox";

const meta: Meta<typeof ConversationList> = {
  title: "Inbox/ConversationList",
  component: ConversationList,
  tags: ["autodocs"],
};

export default meta;
type Story = StoryObj<typeof ConversationList>;

const baseConversations: ConversationItem[] = [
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
  {
    id: "conv-2",
    contactName: "Carlos Ruiz",
    contactSegment: "in_progress",
    preview: "Hola Carlos, ¿puede enviarme fotos del daño?",
    time: "14:02",
    unreadCount: 2,
    automode: "HUMAN",
    status: "open",
    windowStatus: "open",
  },
];

export const Vacio: Story = {
  args: {
    conversations: [],
    activeId: null,
    onSelect: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};

export const Cargando: Story = {
  args: {
    conversations: [],
    activeId: null,
    onSelect: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
  parameters: {
    docs: {
      description: {
        story: "Estado de carga inicial de la lista de conversaciones.",
      },
    },
  },
};

export const Error: Story = {
  args: {
    conversations: [],
    activeId: null,
    onSelect: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
  parameters: {
    docs: {
      description: {
        story: "Estado de error de la lista de conversaciones.",
      },
    },
  },
};

export const ConDatos: Story = {
  args: {
    conversations: baseConversations,
    activeId: "conv-1",
    onSelect: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};
