import type { AiPipelineConfig } from "@agency/core";
import { MOCK_AI_CONFIG } from "@agency/mock";
import { AI_SETTING_KEY } from "@/app/ajustes/ia/profiles";
import type { AppContainer } from "@/lib/runtime";

/*
 * Configuración del motor de IA que recibe el núcleo (docs/06, 2.3; docs/decisions/e13-cierre-ui.md).
 * El presupuesto diario sale de /ajustes/ia (`app_settings`, clave `ai`, campo `dailyBudgetUsd`). El
 * núcleo solo recibe el límite por inyección (`dailyLimitMicroUsd`); no lee el entorno.
 */

/** Convierte USD (número de la UI, dos decimales) a micro-USD. */
export function usdNumberToMicro(usd: number): bigint {
  return BigInt(Math.round(usd * 1_000_000));
}

/**
 * Configuración para una ejecución de IA. En live lee el presupuesto guardado en la UI; en mock (sin
 * tabla de ajustes) usa el respaldo. Si el valor guardado no es un número positivo, también usa el respaldo.
 */
export async function aiPipelineConfigFor(
  container: AppContainer,
  fallbackDailyLimitMicroUsd: bigint,
): Promise<AiPipelineConfig> {
  let dailyLimitMicroUsd = fallbackDailyLimitMicroUsd;
  if ("instance" in container) {
    const stored = await container.instance.getSetting<{ dailyBudgetUsd?: unknown }>(AI_SETTING_KEY);
    const usd = stored?.dailyBudgetUsd;
    if (typeof usd === "number" && Number.isFinite(usd) && usd > 0) dailyLimitMicroUsd = usdNumberToMicro(usd);
  }
  return { ...MOCK_AI_CONFIG, dailyLimitMicroUsd };
}
