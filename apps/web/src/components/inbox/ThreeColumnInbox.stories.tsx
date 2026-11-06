import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { ThreeColumnInbox } from "./three-column-inbox";
import type { ThreeColumnInboxProps } from "./three-column-inbox";
import { storyContact, storyContactMessage, storyConversation, storyConversationList } from "./story-fixtures";

const handlers = {
  onSelectConversation: () => {},
  onSendMessage: () => {},
  onRetryMessage: () => {},
  onDraftDecision: () => {},
  onToggleAutomode: () => {},
  onAssign: () => {},
  onDismissConflict: () => {},
  onReload: () => {},
};

const meta: Meta<typeof ThreeColumnInbox> = {
  title: "Inbox/ThreeColumnInbox",
  component: ThreeColumnInbox,
  tags: ["autodocs"],
  args: { ...handlers, contact: storyContact, messages: [storyContactMessage] },
};

export default meta;
type Story = StoryObj<typeof ThreeColumnInbox>;

const base: Pick<ThreeColumnInboxProps, "conversations" | "activeConversationId"> = {
  conversations: storyConversationList,
  activeConversationId: storyConversation.id,
};

/** Estado vacío: sin conversaciones en la organización. */
export const Vacio: Story = {
  args: { conversations: [], activeConversationId: null, messages: [], contact: null, status: "idle" },
};

/** Cargando la lista de conversaciones. */
export const Cargando: Story = {
  args: { ...base, status: "loading" },
};

/** Error al cargar, con acción de reintento. */
export const Error: Story = {
  args: { conversations: [], activeConversationId: null, messages: [], contact: null, status: "error" },
};

/** Sin conexión con el servidor de mensajería. */
export const Desconectado: Story = {
  args: { ...base, status: "disconnected" },
};

/** Bandeja normal (referencia). */
export const Conectado: Story = {
  args: { ...base, status: "idle" },
};
