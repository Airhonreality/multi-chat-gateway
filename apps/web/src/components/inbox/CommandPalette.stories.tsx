import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { CommandPalette } from "./command-palette";
import { storyConversationList } from "./story-fixtures";

const meta: Meta<typeof CommandPalette> = {
  title: "Inbox/CommandPalette",
  component: CommandPalette,
  tags: ["autodocs"],
  args: {
    conversations: storyConversationList,
    activeConversation: storyConversationList[0],
    onClose: () => {},
    onSelectConversation: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof CommandPalette>;

/** Paleta Ctrl/Cmd+K abierta con conversaciones y acciones. */
export const Abierta: Story = {};
