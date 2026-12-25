/**
 * Contadores del gateway (A8 de la ronda de estabilidad): envíos por resultado, pausas de WhatsApp, cierres y
 * sesiones reemplazadas. Viven en memoria y se reinician con el proceso. Se leen por GET /api/gateway/metrics.
 */
export class Metricas {
  private readonly contadores = new Map<string, number>();

  incrementar(nombre: string, cantidad = 1): void {
    this.contadores.set(nombre, (this.contadores.get(nombre) ?? 0) + cantidad);
  }

  valor(nombre: string): number {
    return this.contadores.get(nombre) ?? 0;
  }

  /** Copia ordenada por nombre, lista para serializar. */
  instantanea(): Record<string, number> {
    return Object.fromEntries([...this.contadores.entries()].sort(([a], [b]) => a.localeCompare(b)));
  }
}
