import type { AiRole } from "@agency/contracts";
import type { z } from "zod";
import type { LLMPort } from "../ports";
import { estimateCostMicroUsd, type PricingByRole } from "./budget";
import type { TimerPort } from "./ports";
import { withTimeout } from "./timeout";

export interface ModelMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
}

export interface ModelCallDeps {
  llm: LLMPort;
  timers: TimerPort;
  timeoutMs: number;
  pricing: PricingByRole;
  /** Registra el coste estimado de la llamada (aunque falle o llegue tarde). */
  recordCost(costMicroUsd: bigint): Promise<void>;
}

export interface ModelFailure {
  code: string;
  message: string;
  retryable: boolean;
  timeout: boolean;
}

export type ModelCall<T> = { ok: true; value: T } | { ok: false; error: ModelFailure };

export interface ToolSpec {
  name: string;
  parameters: z.ZodType;
}

/**
 * Llamada estructurada a un rol del modelo con tiempo de espera y contabilidad de coste.
 * Un resultado que llega después del plazo se descarta.
 */
export async function callModel<T>(
  role: AiRole,
  schema: z.ZodType<T>,
  messages: ModelMessage[],
  tools: ToolSpec[],
  deps: ModelCallDeps,
): Promise<ModelCall<T>> {
  const inputText = messages.map((m) => m.content).join("\n");
  const pending = deps.llm.generateStructured<T>({
    role,
    schema,
    messages,
    ...(tools.length > 0 ? { tools } : {}),
  });
  const timed = await withTimeout(pending, deps.timeoutMs, deps.timers);

  if (!timed.ok) {
    await deps.recordCost(estimateCostMicroUsd(deps.pricing[role], inputText, ""));
    return {
      ok: false,
      error: { code: "LLM_TIMEOUT", message: `El modelo ${role} no respondió en ${deps.timeoutMs} ms`, retryable: true, timeout: true },
    };
  }
  const result = timed.value;
  if (!result.ok) {
    await deps.recordCost(estimateCostMicroUsd(deps.pricing[role], inputText, ""));
    return {
      ok: false,
      error: { code: result.error.code, message: result.error.message, retryable: true, timeout: false },
    };
  }
  await deps.recordCost(estimateCostMicroUsd(deps.pricing[role], inputText, JSON.stringify(result.value)));
  return { ok: true, value: result.value };
}
