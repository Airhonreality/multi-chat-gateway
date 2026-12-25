// Adaptadores de modo real (DATA_MODE=live): sustituyen a los simuladores de @agency/mock cuando no hay
// proveedor real conectado. Un simulador nunca responde ni entrega datos en modo real: la IA se
// desactiva con constancia en el log, y la búsqueda de documentos y la fuente de datos fallan con
// un mensaje claro. No conectan ningún proveedor.
import type { DataSourcePort, DocumentSearchPort, LLMPort, Result } from "@agency/core";
import type { z } from "zod";

/** Código del error de IA desactivada; el pipeline lo recibe como fallo del paso. */
export const AI_DISABLED_SIMULATED = "AI_DISABLED_SIMULATED";

const SIM_AI_MESSAGE =
  "IA desactivada: no hay proveedor de IA real conectado y el simulador no se usa en modo real";

/** LLM de reemplazo: no genera nada y deja constancia en el log en cada intento. */
export class DisabledSimulatedLLM implements LLMPort {
  async generateStructured<T>(args: {
    role: string;
    schema: z.ZodType<T>;
    messages: Array<{ role: string; content: string }>;
    tools?: Array<{ name: string; parameters: z.ZodType }>;
  }): Promise<Result<T, { code: string; message: string }>> {
    console.warn(`ai.disabled_simulated role=${args.role}`);
    return { ok: false, error: { code: AI_DISABLED_SIMULATED, message: SIM_AI_MESSAGE } };
  }
}

/** Búsqueda de documentos sin fuente real: falla con mensaje claro si alguien la usa. */
export class UnavailableDocumentSearch implements DocumentSearchPort {
  async search(): Promise<never> {
    throw new Error("Búsqueda de documentos no disponible en modo real: no hay fuente de documentos conectada");
  }
}

/** Fuente de datos sin conector real: falla con mensaje claro en cada operación. */
export class UnavailableDataSource implements DataSourcePort {
  async introspect(): Promise<Result<unknown, { code: string; message: string }>> {
    return { ok: false, error: { code: "SOURCE_UNAVAILABLE", message: UNAVAILABLE_SOURCE } };
  }
  pull(): AsyncIterable<unknown> {
    // Falla al primer next(), como antes con el generador: no hay datos que devolver.
    return {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<unknown>> => {
          throw new Error(UNAVAILABLE_SOURCE);
        },
      }),
    };
  }
  async healthcheck(): Promise<Result<true, { code: string; message: string }>> {
    return { ok: false, error: { code: "SOURCE_UNAVAILABLE", message: UNAVAILABLE_SOURCE } };
  }
}

const UNAVAILABLE_SOURCE =
  "Fuente de datos no disponible en modo real: no hay conector real conectado";
