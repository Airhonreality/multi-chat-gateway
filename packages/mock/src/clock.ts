import type { Clock } from "@agency/core";

/**
 * Reloj controlable para pruebas y modo mock.
 * Permite avanzar el tiempo manualmente para probar ventanas de 24h,
 * jitter, reintentos y backoff sin depender del reloj real.
 */
export class ControllableClock implements Clock {
  private nowValue: Date;

  constructor(start: Date = new Date("2024-01-01T00:00:00Z")) {
    this.nowValue = new Date(start.getTime());
  }

  now(): Date {
    return new Date(this.nowValue.getTime());
  }

  advance(ms: number): void {
    this.nowValue = new Date(this.nowValue.getTime() + ms);
  }

  set(iso: string | Date): void {
    this.nowValue = new Date(iso);
  }

  getISO(): string {
    return this.nowValue.toISOString();
  }
}
