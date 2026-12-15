import { attachAiRunHandler, attachMockJobHandlers, type InProcessJobPort } from "@agency/mock";
import { aiPipelineConfigFor } from "@/lib/ai-config";
import { llmForAiJob } from "@/lib/ai/adapter";
import { aiBudgetFallbackMicroUsd, type AppContainer } from "@/lib/runtime";

const attached = new WeakSet<AppContainer>();

/**
 * Conecta los manejadores de trabajos al JobPort en proceso del contenedor mock, una sola vez.
 * En modo mock no hay servidor de Inngest: el mismo trabajo se ejecuta de forma síncrona.
 */
export function ensureMockJobs(container: AppContainer): void {
  if (attached.has(container)) return;
  // Comprobación por forma: ver realtimeBusOf sobre las copias del módulo por bundle.
  const jobs = container.jobs as Partial<InProcessJobPort>;
  if (typeof jobs.register !== "function") {
    throw new Error("[jobs] el contenedor mock no expone el JobPort en proceso");
  }
  attachMockJobHandlers(container.jobs as InProcessJobPort, container);
  // La configuración de IA (presupuesto diario) se resuelve en cada ejecución desde /ajustes/ia.
  attachAiRunHandler(
    container.jobs as InProcessJobPort,
    container,
    () => aiPipelineConfigFor(container, aiBudgetFallbackMicroUsd()),
    (job) => llmForAiJob(container, job.organizationId),
  );
  attached.add(container);
}
