import type { Preview } from "@storybook/react";

const preview: Preview = {
  parameters: {
    controls: {
      matchers: {
        color: /(background|color)$/i,
      },
    },
    backgrounds: {
      default: "background",
      values: [
        { name: "background", value: "var(--background)" },
        { name: "foreground", value: "var(--foreground)" },
      ],
    },
  },
};

export default preview;
