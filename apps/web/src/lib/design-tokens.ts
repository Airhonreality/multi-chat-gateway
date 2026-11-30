export const designTokens = {
  color: {
    "color-primary": "hsl(var(--primary))",
    "color-primary-foreground": "hsl(var(--primary-foreground))",
    "color-secondary": "hsl(var(--secondary))",
    "color-secondary-foreground": "hsl(var(--secondary-foreground))",
    "color-muted": "hsl(var(--muted))",
    "color-muted-foreground": "hsl(var(--muted-foreground))",
    "color-accent": "hsl(var(--accent))",
    "color-accent-foreground": "hsl(var(--accent-foreground))",
    "color-destructive": "hsl(var(--destructive))",
    "color-destructive-foreground": "hsl(var(--destructive-foreground))",
    "color-border": "hsl(var(--border))",
    "color-input": "hsl(var(--input))",
    "color-ring": "hsl(var(--ring))",
  },
  space: {
    "space-xs": "0.25rem",
    "space-sm": "0.5rem",
    "space-md": "1rem",
    "space-lg": "1.5rem",
    "space-xl": "2rem",
  },
  radius: {
    "radius-none": "0",
    "radius-sm": "calc(var(--radius) - 4px)",
    "radius-md": "calc(var(--radius) - 2px)",
    "radius-lg": "var(--radius)",
  },
  shadow: {
    "shadow-sm": "0 1px 2px 0 hsl(var(--primary) / 0.05)",
    "shadow-md": "0 4px 6px -1px hsl(var(--primary) / 0.1), 0 2px 4px -1px hsl(var(--primary) / 0.06)",
  },
  typography: {
    "font-sans": "var(--font-sans)",
    "text-xs": "0.75rem",
    "text-sm": "0.875rem",
    "text-base": "1rem",
    "text-lg": "1.125rem",
    "text-xl": "1.25rem",
    "text-2xl": "1.5rem",
  },
} as const;

export type DesignTokens = typeof designTokens;
