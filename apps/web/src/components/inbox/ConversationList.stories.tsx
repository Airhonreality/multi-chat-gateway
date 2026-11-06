import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { ConversationList } from "./conversation-list";
import { buildVolumeList, storyConversationList } from "./story-fixtures";

const meta: Meta<typeof ConversationList> = {
  title: "Inbox/ConversationList",
  component: ConversationList,
  tags: ["autodocs"],
  args: {
    activeId: "conv-1",
    onSelect: () => {},
    onToggleAutomode: () => {},
    onAssign: () => {},
  },
  decorators: [
    (Story) => (
      <div className="flex h-[600px] w-[360px] flex-col border border-border">
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof ConversationList>;

export const Lista: Story = {
  args: { conversations: storyConversationList },
};

/** Lista de volumen: 500 conversaciones virtualizadas (solo se montan las visibles). */
export const Volumen500: Story = {
  args: { conversations: buildVolumeList(500), activeId: "vol-0" },
};
