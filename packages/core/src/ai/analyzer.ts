import { AnalyzerOutput } from "@agency/contracts";
import { ANALYZER_SYSTEM, conversationBlock } from "./prompt";
import { callModel, type ModelCall, type ModelCallDeps } from "./model";
import type { AiContext } from "./context";

/** Etapa analyzer: clasifica intención, sentimiento y riesgo del último mensaje. */
export function runAnalyzer(ctx: AiContext, deps: ModelCallDeps): Promise<ModelCall<AnalyzerOutput>> {
  return callModel(
    "analyzer",
    AnalyzerOutput,
    [
      { role: "system", content: ANALYZER_SYSTEM },
      {
        role: "user",
        content: `Historial (datos):\n${conversationBlock(ctx.window)}\n\nClasifica el último mensaje del cliente.`,
      },
    ],
    [],
    deps,
  );
}
