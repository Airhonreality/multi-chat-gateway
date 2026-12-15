/*
 * Modelo de datos de los ajustes de IA (docs/decisions/e14-agentes-mcp.md, sección 1).
 *
 * - Una conexión = un proveedor: nombre, preset (openrouter | deepseek | openai | personalizado), URL
 *   base y referencia al secreto `ai.<id>.api_key`. La clave nunca está en este modelo.
 * - Ningún nombre de modelo está fijado en el código: los modelos se eligen de la lista que devuelve
 *   el proveedor (`listModels`). Por eso no hay nombres de modelo aquí.
 * - Los ajustes activos (conexión elegida, modelo por etapa y presupuesto) viven en `app_settings`.
 */

/** Presets de proveedor. La URL base es fija para los presets; `personalizado` la pide el operador. */
export const AI_PRESETS = {
  openrouter: { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  deepseek: { label: "DeepSeek", baseUrl: "https://api.deepseek.com" },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  personalizado: { label: "Personalizado (compatible con OpenAI)", baseUrl: null },
} as const;

export const AI_PRESET_IDS = ["openrouter", "deepseek", "openai", "personalizado"] as const;

export type AiPresetId = (typeof AI_PRESET_IDS)[number];

/** Etapas del motor que reciben un modelo. Coinciden con los roles de LLMPort. */
export const AI_ROLES = ["analyzer", "generator", "validator"] as const;

export type AiRole = (typeof AI_ROLES)[number];

export const AI_ROLE_LABELS: Record<AiRole, string> = {
  analyzer: "Analizar",
  generator: "Redactar",
  validator: "Validar",
};

export type AiModels = Record<AiRole, string | null>;

export const EMPTY_AI_MODELS: AiModels = { analyzer: null, generator: null, validator: null };

export interface AiConnection {
  id: string;
  name: string;
  preset: AiPresetId;
  baseUrl: string;
  /** Nombre lógico del secreto en la tabla `secrets` (ver aiConnectionSecretName). */
  secretName: string;
  createdAt: string;
}

export interface AiSettings {
  /** Conexión activa para el motor de IA. null = sin conexión: el motor usa el simulador. */
  connectionId: string | null;
  /** Modelo elegido por etapa, de la lista de la conexión activa. */
  models: AiModels;
  /** Presupuesto diario de IA en USD. Se inyecta en el núcleo en cada ejecución (lib/ai-config.ts). */
  dailyBudgetUsd: number;
}

export const AI_SETTING_KEY = "ai";
export const AI_CONNECTIONS_KEY = "ai_connections";
export const AI_CONNECTIONS_MAX = 10;

export const DEFAULT_AI_SETTINGS: AiSettings = {
  connectionId: null,
  models: { ...EMPTY_AI_MODELS },
  dailyBudgetUsd: 5,
};

/** Nombre del secreto de una conexión: `ai.<id>.api_key`. El id es un UUID generado en el servidor. */
export function aiConnectionSecretName(connectionId: string): string {
  return `ai.${connectionId}.api_key`;
}
