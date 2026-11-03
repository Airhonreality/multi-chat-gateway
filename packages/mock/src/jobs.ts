import type { JobPort } from "@agency/core";

/**
 * JobPort en proceso para modo mock.
 * Ejecuta los eventos de forma síncrona (o diferida opcionalmente).
 * Permite avanzar el tiempo manualmente en pruebas.
 */
export class InProcessJobPort implements JobPort {
  private handlers = new Map<string, (data: unknown) => Promise<void> | void>();
  private emitted: Array<{ id: string; name: string; data: unknown }> = [];

  register(name: string, handler: (data: unknown) => Promise<void> | void): void {
    this.handlers.set(name, handler);
  }

  async emit(event: { id: string; name: string; data: unknown }): Promise<void> {
    this.emitted.push({ ...event });
    const handler = this.handlers.get(event.name);
    if (!handler) return;
    await handler(event.data);
  }

  getEmitted(): Array<{ id: string; name: string; data: unknown }> {
    return [...this.emitted];
  }

  clear(): void {
    this.emitted = [];
  }
}
