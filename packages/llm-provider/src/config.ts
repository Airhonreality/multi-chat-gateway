/**
 * Configuración del proveedor real. Las claves nunca se escriben en el repositorio: se leen de
 * variables de entorno al arrancar. Ningún mensaje de error incluye el valor de la clave.
 */

/** Roles del motor de IA. Los modelos concretos se eligen por variable, no en el código. */
export type LlmRole = "analyzer" | "generator" | "validator";

export interface AnthropicConfig {
  apiKey: string;
  models: Record<LlmRole, string>;
  baseUrl: string;
  timeoutMs: number;
  maxTokens: number;
}

/**
 * Perfil inicial de modelos (doc 04, sección 4). Son valores de configuración: no se han verificado
 * contra la API en este entorno (no hay claves ni red en E9).
 */
export const DEFAULT_MODELS: Record<LlmRole, string> = {
  analyzer: "claude-haiku-5-5",
  generator: "claude-sonnet-5-5",
  validator: "claude-haiku-5-5",
};

export const API_KEY_ENV = "ANTHROPIC_API_KEY";

export class LlmConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmConfigError";
  }
}

/**
 * Lee la configuración del entorno. Lanza si falta la clave; el mensaje solo nombra la variable.
 * Variables opcionales: `AI_MODEL_ANALYZER`, `AI_MODEL_GENERATOR`, `AI_MODEL_VALIDATOR`,
 * `ANTHROPIC_BASE_URL`, `AI_TIMEOUT_MS`.
 */
export function loadAnthropicConfig(env: Record<string, string | undefined>): AnthropicConfig {
  const apiKey = env[API_KEY_ENV]?.trim() ?? "";
  if (apiKey === "") {
    throw new LlmConfigError(`Falta la variable de entorno ${API_KEY_ENV}`);
  }
  const timeoutRaw = env.AI_TIMEOUT_MS;
  const timeoutMs = timeoutRaw === undefined ? 20_000 : Number(timeoutRaw);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new LlmConfigError("AI_TIMEOUT_MS debe ser un entero positivo");
  }
  return {
    apiKey,
    models: {
      analyzer: env.AI_MODEL_ANALYZER ?? DEFAULT_MODELS.analyzer,
      generator: env.AI_MODEL_GENERATOR ?? DEFAULT_MODELS.generator,
      validator: env.AI_MODEL_VALIDATOR ?? DEFAULT_MODELS.validator,
    },
    baseUrl: env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com",
    timeoutMs,
    maxTokens: 1024,
  };
}
