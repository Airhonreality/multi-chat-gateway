import type { AiRole } from "@agency/contracts";

/** Estado del presupuesto diario. `exhausted` fuerza draft_only en el pipeline. */
export type BudgetState = "ok" | "alert" | "exhausted";

/** Umbral de alerta (porcentaje del límite diario). */
export const BUDGET_ALERT_PERCENT = BigInt(80);

export function budgetState(spent: bigint, limit: bigint): BudgetState {
  if (spent >= limit) return "exhausted";
  if (spent * BigInt(100) >= limit * BUDGET_ALERT_PERCENT) return "alert";
  return "ok";
}

/** Precio por millón de tokens, en micro-USD (versionado en `model_pricing` en producción). */
export interface ModelPricing {
  inputPerMTokMicroUsd: number;
  outputPerMTokMicroUsd: number;
}

export type PricingByRole = Record<AiRole, ModelPricing>;

/** Estimación de tokens (≈ 4 caracteres por token). Suficiente para el corte de presupuesto. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateCostMicroUsd(pricing: ModelPricing, inputText: string, outputText: string): bigint {
  const micro =
    (estimateTokens(inputText) * pricing.inputPerMTokMicroUsd +
      estimateTokens(outputText) * pricing.outputPerMTokMicroUsd) /
    1_000_000;
  return BigInt(Math.ceil(micro));
}

/** Día UTC en formato `YYYY-MM-DD`, clave del contador diario. */
export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}
