/**
 * Política de reintentos del relay del outbox (doc 03, 4.4): backoff exponencial con jitter
 * y tope de intentos. Funciones puras: el azar se inyecta y el instante lo pone el llamador
 * con su Clock, así que las pruebas son deterministas.
 */

export interface RetryPolicy {
  /** Intentos totales (el primero incluido). Al agotarlos, el elemento pasa a `dead`. */
  maxAttempts: number;
  /** Retardo tras el primer fallo, antes del jitter. */
  baseDelayMs: number;
  /** Tope del retardo exponencial, antes del jitter. */
  maxDelayMs: number;
}

/** Ocho intentos como fija el doc 03; retardos de 1 s a 10 min. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 8,
  baseDelayMs: 1_000,
  maxDelayMs: 10 * 60 * 1_000,
};

/**
 * Retardo antes del siguiente intento, tras `failedAttempts` fallos transitorios (>= 1).
 * El tope exponencial es min(maxDelayMs, baseDelayMs * 2^(failedAttempts - 1)). El jitter
 * "igual" reparte el resultado en [tope/2, tope]: nunca cero, nunca más de lo calculado.
 */
export function backoffDelayMs(
  failedAttempts: number,
  policy: RetryPolicy,
  random: () => number,
): number {
  if (!Number.isInteger(failedAttempts) || failedAttempts < 1) {
    throw new RangeError("failedAttempts debe ser un entero >= 1");
  }
  const exponential = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (failedAttempts - 1));
  const half = exponential / 2;
  return Math.round(half + random() * half);
}

/** Reintenta solo errores transitorios y mientras queden intentos. */
export function shouldRetry(
  failedAttempts: number,
  policy: RetryPolicy,
  retryable: boolean,
): boolean {
  return retryable && failedAttempts < policy.maxAttempts;
}
