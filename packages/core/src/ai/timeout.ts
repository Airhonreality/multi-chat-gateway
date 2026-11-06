import type { TimerPort } from "./ports";

/** Temporizador real (setTimeout). En pruebas se sustituye por uno controlable. */
export const systemTimers: TimerPort = {
  start(ms) {
    let handle: ReturnType<typeof setTimeout> | undefined;
    const elapsed = new Promise<void>((resolve) => {
      handle = setTimeout(resolve, ms);
    });
    return {
      elapsed,
      cancel: () => {
        if (handle !== undefined) clearTimeout(handle);
      },
    };
  },
};

export type TimedResult<T> = { ok: true; value: T } | { ok: false; timeout: true };

/**
 * Espera `work` como máximo `ms`. Si el plazo vence, devuelve `timeout` y el resultado tardío
 * se descarta: nunca se usa una respuesta que llegó fuera de plazo.
 */
export async function withTimeout<T>(work: Promise<T>, ms: number, timers: TimerPort): Promise<TimedResult<T>> {
  const timer = timers.start(ms);
  try {
    return await Promise.race([
      work.then((value): TimedResult<T> => ({ ok: true, value })),
      timer.elapsed.then((): TimedResult<T> => ({ ok: false, timeout: true })),
    ]);
  } finally {
    timer.cancel();
  }
}
