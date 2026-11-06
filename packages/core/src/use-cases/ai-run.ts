import { runAiPipeline, type AiPipelineConfig, type AiPipelinePorts, type PipelineOutcome } from "../ai/pipeline";
import type { UseCaseResult } from "../application";
import { err, ok } from "../ports";

/**
 * Deduplicación de ejecuciones de IA por clave de evento (`ai.run.requested`). Una clave ya
 * reservada (en curso o terminada) no vuelve a ejecutar el pipeline. Si la ejecución lanza una
 * excepción o termina en error reintentable, la reserva se libera para que el reintento pueda
 * ejecutar. Adaptador en mock: memoria del contenedor. En producción debe ser una restricción
 * única en base de datos (E5/E7); no es un puerto de AiRunRepository para no tocar packages/db.
 */
export interface AiRunDedupePort {
  /** true si la clave se reserva ahora; false si ya estaba reservada. */
  claim(key: string): Promise<boolean>;
  release(key: string): Promise<void>;
}

export interface AiRunRequestInput {
  /** Id del evento `ai.run.requested`. El mismo id no ejecuta el pipeline dos veces. */
  eventKey: string;
  organizationId: string;
  conversationId: string;
}

export type AiRunRequestOutput = PipelineOutcome | { status: "duplicate"; eventKey: string };

export type AiRunDeps = AiPipelinePorts & { aiRunDedupe: AiRunDedupePort };

/**
 * Caso de uso: ejecuta el pipeline de IA para una conversación en AI_ON. La decisión (enviar,
 * borrador o escalar) la aplica el propio pipeline con `dispatchMessage` (CAS sobre la versión
 * leída), así que no hay una segunda vía de envío.
 */
export async function runAiRequest(
  input: AiRunRequestInput,
  deps: AiRunDeps,
  config: AiPipelineConfig,
): Promise<UseCaseResult<AiRunRequestOutput>> {
  if (!input.eventKey) {
    return err({ code: "INVALID_INPUT", message: "El evento de IA no tiene clave de evento" });
  }
  const claimed = await deps.aiRunDedupe.claim(input.eventKey);
  if (!claimed) return ok({ status: "duplicate", eventKey: input.eventKey });

  let outcome: PipelineOutcome;
  try {
    outcome = await runAiPipeline(
      { organizationId: input.organizationId, conversationId: input.conversationId },
      deps,
      config,
    );
  } catch (error) {
    await deps.aiRunDedupe.release(input.eventKey);
    throw error;
  }
  // Los fallos reintentables no cierran la clave: un reintento del mismo evento debe ejecutar.
  if (outcome.status === "error" || outcome.status === "timeout") {
    await deps.aiRunDedupe.release(input.eventKey);
  }
  return ok(outcome);
}
