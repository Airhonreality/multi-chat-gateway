/**
 * Error fatal de un conector: aborta la pasada. Las filas inválidas no lanzan; se emiten como
 * `row_error`. `retryable` indica si reanudar más tarde puede tener éxito (red, 429, 5xx).
 */
export class SourceConnectorError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = "SourceConnectorError";
  }
}
