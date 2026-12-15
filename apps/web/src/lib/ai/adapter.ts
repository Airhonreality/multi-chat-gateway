import type { LLMPort, SecretsPort } from "@agency/core";
import { OpenAICompatibleLLM , type ProviderFetchLike as FetchLike } from "@agency/llm-provider";
import {
  AI_ROLES,
  AI_ROLE_LABELS,
  type AiConnection,
  type AiModels,
  type AiPresetId,
  type AiRole,
  type AiSettings,
} from "@/app/ajustes/ia/profiles";
import { readAiConnections, readAiSettings } from "@/app/ajustes/ia/service";
import type { LiveContainer } from "@agency/db";
import { isLiveContainer, type AppContainer } from "@/lib/runtime";

/*
 * Selección del adaptador de IA para cada ejecución (docs/decisions/e14-agentes-mcp.md, sección 1).
 *
 * - Real: hay conexión activa, los tres roles tienen modelo y la clave cifrada se puede leer. Se
 *   construye OpenAICompatibleLLM con el `fetch` global. La clave vive solo en esta función y en el
 *   adaptador; no se devuelve ni se registra.
 * - Simulado: cualquier otro caso. Se usa el LLM del contenedor (SimulatedLLM en live) y el estado
 *   lo dice con un motivo, sin valores de secretos.
 */

/** Timeout por llamada al proveedor. Coincide con el valor por defecto de packages/llm-provider. */
export const AI_CALL_TIMEOUT_MS = 20_000;
export const AI_CALL_MAX_TOKENS = 1024;

export type AiAdapterStatus =
  | {
      mode: "real";
      connectionId: string;
      connectionName: string;
      preset: AiPresetId;
      baseUrl: string;
      models: Record<AiRole, string>;
    }
  | { mode: "simulado"; reason: string };

export interface AiAdapterChoice {
  llm: LLMPort;
  status: AiAdapterStatus;
}

export interface ResolveAiAdapterInput {
  settings: AiSettings;
  connections: AiConnection[];
  /** Devuelve la clave en claro del secreto. Puede lanzar si no existe o no se descifra. */
  readKey: (secretName: string) => Promise<string>;
  fetch: FetchLike;
  timeoutMs?: number;
  /** LLM que se usa cuando no hay conexión real (en live, el simulador del contenedor). */
  fallback: LLMPort;
}

/** Función pura de resolución: sin base de datos ni red propia, probable con `fetch` simulado. */
export async function resolveAiAdapter(input: ResolveAiAdapterInput): Promise<AiAdapterChoice> {
  const simulated = (reason: string): AiAdapterChoice => ({ llm: input.fallback, status: { mode: "simulado", reason } });
  const { settings } = input;
  if (settings.connectionId === null) return simulated("No hay conexión de IA elegida. Se usa el simulador.");
  const connection = input.connections.find((c) => c.id === settings.connectionId);
  if (!connection) return simulated("La conexión elegida ya no existe. Se usa el simulador.");

  const missing = AI_ROLES.filter((role) => settings.models[role] === null);
  if (missing.length > 0) {
    const names = missing.map((role) => AI_ROLE_LABELS[role].toLowerCase()).join(", ");
    return simulated(`Falta elegir modelo para: ${names}. Se usa el simulador.`);
  }

  let apiKey: string;
  try {
    apiKey = await input.readKey(connection.secretName);
  } catch {
    // El error del cifrado puede contener datos internos: no se reenvía.
    return simulated("No se pudo leer la clave guardada de la conexión. Se usa el simulador.");
  }
  if (apiKey.trim() === "") return simulated("La conexión no tiene clave guardada. Se usa el simulador.");

  const models = requireModels(settings.models);
  const llm = new OpenAICompatibleLLM({
    config: {
      baseUrl: connection.baseUrl,
      apiKey,
      models,
      timeoutMs: input.timeoutMs ?? AI_CALL_TIMEOUT_MS,
      maxTokens: AI_CALL_MAX_TOKENS,
    },
    fetch: input.fetch,
  });
  return {
    llm,
    status: {
      mode: "real",
      connectionId: connection.id,
      connectionName: connection.name,
      preset: connection.preset,
      baseUrl: connection.baseUrl,
      models,
    },
  };
}

function requireModels(models: AiModels): Record<AiRole, string> {
  return {
    analyzer: models.analyzer ?? "",
    generator: models.generator ?? "",
    validator: models.validator ?? "",
  };
}

/** `fetch` global para las llamadas reales. Es el único punto de la app que abre conexiones de IA. */
export const globalFetch: FetchLike = (url, init) => fetch(url, init);

/** Adaptador para una organización en el contenedor live. Lee ajustes y conexiones de la base. */
export async function resolveAiAdapterFor(
  container: Pick<LiveContainer, "instance" | "llm"> & { secretsPort: SecretsPort },
  organizationId: string,
  fetchImpl: FetchLike = globalFetch,
): Promise<AiAdapterChoice> {
  const [settings, connections] = await Promise.all([readAiSettings(container.instance), readAiConnections(container.instance)]);
  return resolveAiAdapter({
    settings,
    connections,
    readKey: (secretName) => container.secretsPort.get({ organizationId, name: secretName }),
    fetch: fetchImpl,
    fallback: container.llm,
  });
}

/**
 * LLM de una ejecución del pipeline. En live elige conexión real o simulado; en mock devuelve
 * undefined y el pipeline usa el LLM simulado del contenedor (sin base de ajustes).
 */
export async function llmForAiJob(container: AppContainer, organizationId: string): Promise<LLMPort | undefined> {
  if (!isLiveContainer(container)) return undefined;
  return (await resolveAiAdapterFor(container, organizationId)).llm;
}
