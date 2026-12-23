/**
 * Sí el error es la cancelación de una petición por el cliente: la conexión se cerró a mitad de la petición
 * (Node: "aborted" con ECONNRESET) o una señal de cancelación (AbortError). No es un fallo de la aplicación:
 * no debe reportarse como error. Solo mira nombre, mensaje y código; nunca el contenido de la petición.
 */
export function esCancelacionDelCliente(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { name, message, code } = error as { name?: unknown; message?: unknown; code?: unknown };
  if (name === "AbortError") return true;
  return message === "aborted" && code === "ECONNRESET";
}
