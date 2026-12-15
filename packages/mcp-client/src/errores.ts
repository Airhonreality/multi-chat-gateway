/**
 * Códigos estables de error del cliente MCP. Los mensajes son fijos y nunca incluyen
 * cabeceras, valores de secretos, rutas de entorno ni texto crudo devuelto por el servidor.
 */
export type CodigoErrorMcp =
  | "CONFIG_INVALIDA"
  | "COMANDO_CON_METACARACTERES"
  | "COMANDO_NO_PERMITIDO"
  | "CONEXION_FALLIDA"
  | "TIEMPO_AGOTADO"
  | "ARGUMENTOS_INVALIDOS"
  | "ERROR_PROTOCOLO"
  | "ERROR_TRANSPORTE"
  | "DESCONECTADO";

export class McpClientError extends Error {
  readonly codigo: CodigoErrorMcp;

  constructor(codigo: CodigoErrorMcp, mensaje: string) {
    super(mensaje);
    this.name = "McpClientError";
    this.codigo = codigo;
  }
}
