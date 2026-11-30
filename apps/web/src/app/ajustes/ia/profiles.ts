/*
 * Proveedores y perfiles de modelo de IA que ofrece la pantalla (docs/05, F4 ítem 1). Los nombres de
 * modelo coinciden con DEFAULT_MODELS de packages/llm-provider; si cambian allí, cambian aquí.
 * Solo Anthropic está implementado: el resto se muestra como pendiente.
 */
export const AI_PROVIDERS = [
  { value: "anthropic", label: "Anthropic", available: true },
  { value: "deepseek", label: "DeepSeek (pendiente: sin adaptador, ver docs/decisions/e9-motor-ia.md)", available: false },
] as const;

export type AiProvider = (typeof AI_PROVIDERS)[number]["value"];

export const AI_PROFILES = {
  equilibrado: {
    label: "Equilibrado: Haiku para analizar y validar, Sonnet para redactar",
    models: { analyzer: "claude-haiku-5-5", generator: "claude-sonnet-5-5", validator: "claude-haiku-5-5" },
  },
  economico: {
    label: "Económico: Haiku en todas las etapas",
    models: { analyzer: "claude-haiku-5-5", generator: "claude-haiku-5-5", validator: "claude-haiku-5-5" },
  },
} as const;

export type AiProfile = keyof typeof AI_PROFILES;

export const AI_SETTING_KEY = "ai";

export interface AiSettings {
  provider: AiProvider;
  profile: AiProfile;
  /** Presupuesto diario de IA en USD. Se inyecta en el núcleo en cada ejecución (apps/web/src/lib/ai-config.ts). */
  dailyBudgetUsd: number;
}

export const DEFAULT_AI_SETTINGS: AiSettings = { provider: "anthropic", profile: "equilibrado", dailyBudgetUsd: 5 };
