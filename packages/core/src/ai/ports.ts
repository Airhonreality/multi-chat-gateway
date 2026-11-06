/**
 * Puertos propios del motor de IA. Los puertos genéricos (LLMPort, Clock, IdGenerator,
 * repositorios) siguen en ../ports.ts y ../application.ts.
 */

export interface DocumentChunk {
  id: string;
  text: string;
  /** Localizador de la fuente (página, sección). Lo usan las citas. */
  sourceLocator: string;
}

/** Búsqueda documental de solo lectura, acotada a la organización. */
export interface DocumentSearchPort {
  search(organizationId: string, query: string, limit: number): Promise<DocumentChunk[]>;
}

/** Consumo diario de IA por organización. Montos en micro-USD; día en formato UTC `YYYY-MM-DD`. */
export interface AiBudgetPort {
  spentOn(organizationId: string, day: string): Promise<bigint>;
  record(organizationId: string, day: string, costMicroUsd: bigint): Promise<void>;
}

/** Temporizador inyectado para los tiempos de espera del pipeline. */
export interface TimerPort {
  /** `elapsed` se resuelve tras `ms`; `cancel` libera el temporizador si ya no hace falta. */
  start(ms: number): { elapsed: Promise<void>; cancel(): void };
}
