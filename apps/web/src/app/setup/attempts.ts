/**
 * Límite de intentos del SETUP_TOKEN: 5 por minuto (docs/06, sección 3.2 paso 2). Cuenta cada envío
 * del token, correcto o no. Es un contador en proceso: en un despliegue con varias instancias de
 * servidor cada una tiene el suyo (límite por instancia, no global). Ver docs/decisions/e13-ui-admin.md.
 */
export const SETUP_ATTEMPTS_PER_MINUTE = 5;
const WINDOW_MS = 60_000;

export class SetupAttemptLimiter {
  private readonly stamps: number[] = [];

  constructor(private readonly limit = SETUP_ATTEMPTS_PER_MINUTE) {}

  /** true si el intento cabe en la ventana (y lo registra). false si ya hay `limit` en el último minuto. */
  tryAttempt(now: number): boolean {
    while (this.stamps.length > 0 && now - this.stamps[0]! >= WINDOW_MS) this.stamps.shift();
    if (this.stamps.length >= this.limit) return false;
    this.stamps.push(now);
    return true;
  }

  /** Intentos registrados en la ventana (para pruebas). */
  count(now: number): number {
    return this.stamps.filter((t) => now - t < WINDOW_MS).length;
  }
}

const SLOT = Symbol.for("agency.setup-attempts");

/** Un solo limitador por proceso, aunque el módulo se recargue en desarrollo. */
export function setupAttempts(): SetupAttemptLimiter {
  const holder = globalThis as unknown as Record<symbol, SetupAttemptLimiter | undefined>;
  holder[SLOT] ??= new SetupAttemptLimiter();
  return holder[SLOT];
}
