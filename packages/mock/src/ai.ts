import {
  DEFAULT_PIPELINE_TIMEOUTS,
  runAiRequest,
  type AiBudgetPort,
  type AiPipelineConfig,
  type AiRunDedupePort,
  type AiRunDeps,
  type AiRunRequestOutput,
  type DocumentSearchPort,
  type PersonaPolicy,
  type PricingByRole,
} from "@agency/core";
import type { FlujosPort, LLMPort } from "@agency/core";
import type { InProcessJobPort } from "./jobs";

/** Nombre del evento de Inngest y del JobPort en proceso que dispara una ejecución de IA. */
export const AI_RUN_EVENT = "ai.run.requested";

/** Datos del evento. `eventKey` es el id del evento: la clave de deduplicación. */
export interface AiRunJobData {
  eventKey: string;
  organizationId: string;
  conversationId: string;
}

/** Puertos del trabajo. `aiBudget` y `documents` son los nombres con que el contenedor los expone. */
export type AiJobDeps = Omit<AiRunDeps, "budget" | "documents" | "aiRunDedupe"> & {
  aiBudget: AiBudgetPort;
  documents: DocumentSearchPort;
  aiRunDedupe: AiRunDedupePort;
};

/** Deduplicación en memoria del contenedor mock. */
export class MemoryAiRunDedupe implements AiRunDedupePort {
  private keys = new Set<string>();

  async claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return false;
    this.keys.add(key);
    return true;
  }

  async release(key: string): Promise<void> {
    this.keys.delete(key);
  }
}

/**
 * Configuración del motor en modo mock. Los precios son los de la prueba de E9 (no son tarifas
 * reales); el límite diario de 5 USD es ilustrativo. El modelo real lo fija E9 con el proveedor.
 */
export const MOCK_AI_PERSONA: PersonaPolicy = {
  defaultMode: "auto_send",
  actionModes: {},
  prohibitedTerms: ["garantía total"],
};

export const MOCK_PRICING: PricingByRole = {
  analyzer: { inputPerMTokMicroUsd: 1_000_000, outputPerMTokMicroUsd: 4_000_000 },
  generator: { inputPerMTokMicroUsd: 3_000_000, outputPerMTokMicroUsd: 15_000_000 },
  validator: { inputPerMTokMicroUsd: 1_000_000, outputPerMTokMicroUsd: 4_000_000 },
};

export const MOCK_AI_CONFIG: AiPipelineConfig = {
  persona: MOCK_AI_PERSONA,
  language: "es",
  channelMaxTextLength: 4096,
  maxContextTokens: 1500,
  maxContextMessages: 30,
  dailyLimitMicroUsd: BigInt(5_000_000),
  pricing: MOCK_PRICING,
  timeoutMs: DEFAULT_PIPELINE_TIMEOUTS.timeoutMs,
  totalTimeoutMs: DEFAULT_PIPELINE_TIMEOUTS.totalTimeoutMs,
  maxRewrites: 1,
  staleAfterDays: 30,
};

export class AiPipelineJobFailedError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AiPipelineJobFailedError";
  }
}

/**
 * Trabajo `ai-pipeline`: ejecuta el pipeline de IA para una conversación. Lo llama la función de
 * Inngest y el JobPort en proceso del modo mock. Idempotente por `eventKey`: un evento repetido
 * devuelve `duplicate` y no envía nada.
 */
export async function aiPipelineJob(
  deps: AiJobDeps,
  data: AiRunJobData,
  config: AiPipelineConfig = MOCK_AI_CONFIG,
  llm?: LLMPort,
  flujos?: FlujosPort,
): Promise<AiRunRequestOutput> {
  // `llm` elige el adaptador de esta ejecución (conexión real o simulado). Sin él, usa el del contenedor.
  // `flujos` selecciona el flujo activo. Sin él, el turno usa el pipeline E9 (modo mock).
  const result = await runAiRequest(
    { eventKey: data.eventKey, organizationId: data.organizationId, conversationId: data.conversationId },
    { ...deps, budget: deps.aiBudget, documents: deps.documents, ...(llm ? { llm } : {}), ...(flujos ? { flujos } : {}) },
    config,
  );
  if (!result.ok) throw new AiPipelineJobFailedError(result.error.code, result.error.message);
  return result.value;
}

/**
 * Registra el manejador de `ai.run.requested` en el JobPort en proceso. `resolveConfig` se consulta en
 * cada ejecución: así el presupuesto diario que guarda la UI llega al núcleo sin reiniciar el proceso.
 */
export function attachAiRunHandler(
  jobs: InProcessJobPort,
  deps: AiJobDeps,
  resolveConfig: () => Promise<AiPipelineConfig> = async () => MOCK_AI_CONFIG,
  resolveLlm?: (data: AiRunJobData) => Promise<LLMPort | undefined>,
): void {
  jobs.register(AI_RUN_EVENT, async (data) => {
    const job = data as AiRunJobData;
    await aiPipelineJob(deps, job, await resolveConfig(), resolveLlm ? await resolveLlm(job) : undefined);
  });
}
