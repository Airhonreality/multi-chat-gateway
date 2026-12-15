/**
 * Detector de señales de límite de WhatsApp (plan §6). Devuelve un motivo de pausa automática
 * cuando se cumple una condición; quien llama decide cómo pausar.
 *
 * - Desconexiones repetidas (no cierres por sesión cerrada): `disconnectLimit` en `windowMs`.
 * - Respuestas 429 o 403 de WhatsApp a operaciones de historial (fetchMessageHistory).
 *   Los 403 de descarga de medios NO cuentan: indican medio expirado, no límite.
 */
export interface RateGuardOptions {
  disconnectLimit: number;
  windowMs: number;
  now: () => number;
}

export class RateGuard {
  private disconnects: number[] = [];

  constructor(private readonly options: RateGuardOptions) {}

  /** Registra una desconexión transitoria. Devuelve el motivo si el umbral se alcanza (y reinicia el conteo). */
  recordDisconnect(): string | null {
    const now = this.options.now();
    this.disconnects = this.disconnects.filter((t) => now - t <= this.options.windowMs);
    this.disconnects.push(now);
    if (this.disconnects.length < this.options.disconnectLimit) return null;
    const count = this.disconnects.length;
    this.disconnects = [];
    return `${count} desconexiones en ${Math.round(this.options.windowMs / 60_000)} min`;
  }

  /** Clasifica un código HTTP de WhatsApp de una operación de historial. */
  recordWhatsAppStatus(statusCode: number | undefined): string | null {
    if (statusCode === 429) return "WhatsApp respondió 429 (demasiadas peticiones)";
    if (statusCode === 403) return "WhatsApp respondió 403 a la carga de historial";
    return null;
  }
}

/**
 * Decide si un cierre de socket cuenta para la pausa automática por desconexiones.
 * - Parado propio del gateway (SIGTERM/SIGINT): no cuenta, lo provoca el propio proceso.
 * - 408 (caducidad de QR o pérdida de conexión) y 515 (reinicio pedido por WhatsApp tras emparejar): no cuentan.
 * - Sin código (cierre sin motivo fuera de un parado): cuenta.
 * Los 401/500/440 los gestiona el propio socket (sesión), no la pausa.
 */
export function cuentaComoDesconexion(params: { statusCode: number | undefined; parando: boolean }): boolean {
  if (params.parando) return false;
  if (params.statusCode === 408 || params.statusCode === 515) return false;
  return true;
}
