import { isDue } from "./policy";
import { transcribeVoiceNote, type TranscriptionDeps, type TranscriptionOutcome } from "./service";

/**
 * Trabajador de transcripción. Concurrencia 1: procesa las notas de una en una (la transcripción
 * consume CPU). Cada pasada toma un lote de pendientes vencidos; si la cola queda vacía espera
 * `intervalMs` antes de volver a mirar.
 */
export interface TranscriptionWorkerOptions {
  deps: TranscriptionDeps;
  intervalMs: number;
  batchSize?: number;
  onError?: (error: unknown) => void;
}

export interface TranscriptionTickResult {
  processed: number;
  outcomes: TranscriptionOutcome[];
}

/** Una pasada: toma hasta `limit` notas vencidas y las transcribe en serie. */
export async function runTranscriptionTick(deps: TranscriptionDeps, limit = 1): Promise<TranscriptionTickResult> {
  const now = deps.clock.now();
  const due = (await deps.queue.findDue(now, limit)).filter((c) => isDue(c.transcription, now));
  const outcomes: TranscriptionOutcome[] = [];
  for (const candidate of due) {
    outcomes.push(await transcribeVoiceNote(candidate, deps));
  }
  return { processed: outcomes.length, outcomes };
}

export interface TranscriptionWorker {
  /** Detiene el bucle tras la pasada en curso. */
  stop(): void;
  /** Resuelve cuando la pasada en curso termina (para pruebas y cierre ordenado). */
  idle(): Promise<void>;
}

/** Bucle en segundo plano. Sin solapamiento: una pasada no empieza hasta que acabe la anterior. */
export function startTranscriptionWorker(options: TranscriptionWorkerOptions): TranscriptionWorker {
  const batchSize = options.batchSize ?? 1;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let current: Promise<void> = Promise.resolve();

  const loop = async (): Promise<void> => {
    if (stopped) return;
    let delay = options.intervalMs;
    try {
      const { processed } = await runTranscriptionTick(options.deps, batchSize);
      // Si había trabajo, la siguiente pasada va enseguida; si no, espera el intervalo.
      if (processed > 0) delay = 0;
    } catch (error) {
      options.onError?.(error);
    }
    if (!stopped) timer = setTimeout(() => void run(), delay);
  };

  const run = (): Promise<void> => {
    current = loop();
    return current;
  };

  timer = setTimeout(() => void run(), 0);
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
    idle() {
      return current;
    },
  };
}
