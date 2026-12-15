import { AnthropicLLM, type FetchLike } from "./anthropic";
import { loadAnthropicConfig, type AnthropicConfig } from "./config";

export { AnthropicLLM, toApiMessages, jsonSchemaFor, extractToolInput, type FetchLike } from "./anthropic";
export { loadAnthropicConfig, DEFAULT_MODELS, API_KEY_ENV, LlmConfigError, type AnthropicConfig, type LlmRole } from "./config";

/**
 * Punto de arranque: lee la clave del entorno y devuelve el adaptador. `fetch` es obligatorio:
 * el paquete no crea conexiones por su cuenta, así las pruebas nunca llegan a la red.
 */
export function createAnthropicLLM(env: Record<string, string | undefined>, fetchImpl: FetchLike): AnthropicLLM {
  const config: AnthropicConfig = loadAnthropicConfig(env);
  return new AnthropicLLM({ config, fetch: fetchImpl });
}

export { OpenAICompatibleLLM, providerRequest, extractToolArguments, parametersSchemaFor, toChatMessages, httpFailureCode, type OpenAICompatibleConfig, type LlmFailure, type ProviderResponse } from "./openai-compatible";
export { listModels, probeModel, parseModelList, perMTok, type ProviderModel } from "./models";

/** Tipos de fetch del adaptador compatible con OpenAI (distintos del de Anthropic, que exporta el índice). */
export type { FetchInit as ProviderFetchInit, FetchLike as ProviderFetchLike } from "./openai-compatible";
