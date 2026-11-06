/**
 * Errores del adaptador. El mensaje es fijo y nunca incluye detalles del proveedor: un error de
 * Ably puede citar cabeceras o la clave, y los logs del proceso no deben recibirlos.
 */
export type AblyRealtimeErrorCode =
  | "CHANNEL_NOT_ALLOWED"
  | "INVALID_EVENT"
  | "PAYLOAD_TOO_LARGE"
  | "PUBLISH_FAILED"
  | "TOKEN_FAILED"
  | "CLIENT_INIT_FAILED";

export class AblyRealtimeError extends Error {
  readonly code: AblyRealtimeErrorCode;

  constructor(code: AblyRealtimeErrorCode, message: string) {
    super(message);
    this.name = "AblyRealtimeError";
    this.code = code;
  }
}
