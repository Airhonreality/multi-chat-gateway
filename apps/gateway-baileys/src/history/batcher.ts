/**
 * Agrupa envíos individuales en lotes (plan §3.1). Cada `add` devuelve una promesa que se resuelve
 * o rechaza según el resultado de SU elemento, así que la lógica de reintentos de la cola no cambia.
 *
 * Los resultados se emparejan por posición con el lote enviado, no por id: un mismo
 * `providerMessageId` puede aparecer dos veces (mensaje y su revocación).
 */
export interface BatchItemResult {
  ok: boolean;
  duplicate?: boolean;
  code?: string;
}

export class BatchRejectedError extends Error {
  constructor(readonly code: string) {
    super(`lote rechazado: ${code}`);
    this.name = "BatchRejectedError";
  }
}

interface Pending<T> {
  item: T;
  resolve: () => void;
  reject: (error: unknown) => void;
}

export interface BatcherOptions {
  maxBatch: number;
  flushMs: number;
}

export class EventBatcher<T> {
  private queue: Array<Pending<T>> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Serializa los envíos: un lote termina antes de que empiece el siguiente. */
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly send: (items: T[]) => Promise<BatchItemResult[]>,
    private readonly options: BatcherOptions,
  ) {
    if (options.maxBatch < 1) throw new Error("EventBatcher: maxBatch debe ser >= 1");
  }

  add(item: T): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ item, resolve, reject });
      if (this.queue.length >= this.options.maxBatch) {
        this.cancelTimer();
        this.flush();
      } else {
        this.scheduleTimer();
      }
    });
  }

  /** Número de elementos esperando a ser enviados. */
  get pending(): number {
    return this.queue.length;
  }

  /** Envía todo lo pendiente y resuelve cuando termina el último lote. */
  drain(): Promise<void> {
    this.cancelTimer();
    while (this.queue.length > 0) this.flush();
    return this.chain;
  }

  private scheduleTimer(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.options.flushMs);
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private flush(): void {
    const batch = this.queue.splice(0, this.options.maxBatch);
    if (batch.length === 0) return;
    this.chain = this.chain.then(() => this.run(batch));
  }

  private async run(batch: Array<Pending<T>>): Promise<void> {
    let results: BatchItemResult[];
    try {
      results = await this.send(batch.map((p) => p.item));
    } catch (error) {
      for (const p of batch) p.reject(error);
      return;
    }
    if (!Array.isArray(results) || results.length !== batch.length) {
      const error = new BatchRejectedError("RESPUESTA_INCOMPLETA");
      for (const p of batch) p.reject(error);
      return;
    }
    batch.forEach((p, i) => {
      const result = results[i]!;
      if (result.ok) p.resolve();
      else p.reject(new BatchRejectedError(result.code ?? "EVENTO_RECHAZADO"));
    });
  }
}
