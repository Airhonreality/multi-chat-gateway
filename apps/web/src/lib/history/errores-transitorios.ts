/**
 * Fallos transitorios de la ingesta de historial (D102).
 *
 * Un fallo transitorio (la base o la red no están disponibles, o una transacción choca con otra y debe repetirse)
 * tumba el lote entero con 503: el gateway lo reintenta sin gastar intento. Cualquier otro fallo es determinista para
 * su evento: ese evento queda como `ok: false` con `code: "INTERNAL"` y el resto del lote se ingiere.
 *
 * Lista explícita. Lo que no esté en ella cuenta como no transitorio:
 * - red y sockets (códigos de Node): ECONNREFUSED, ECONNRESET, ETIMEDOUT, EPIPE, EAI_AGAIN;
 * - PostgreSQL, base no disponible: 57P01 (admin_shutdown), 57P02 (crash_shutdown), 57P03 (cannot_connect_now),
 *   53300 (too_many_connections) y la clase 08 (excepciones de conexión: 08000, 08001, 08003, 08004, 08006, 08007, 08P01);
 * - PostgreSQL, reintentables: 40001 (serialization_failure), 40P01 (deadlock_detected), 55P03 (lock_not_available)
 *   y 57014 (query_canceled).
 *
 * El código se busca en el error y en sus causas, porque el ORM y el driver envuelven el error de PostgreSQL en `cause`.
 * Un error sin código (p. ej. el de una base PGlite cerrada) no se clasifica por su texto: la ruta comprueba que la base
 * está abierta antes de ingerir (ver `baseDisponible` en ports.ts).
 */
const CODIGOS_DE_RED = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN"]);
const CODIGOS_POSTGRES_NO_DISPONIBLE = new Set(["57P01", "57P02", "57P03", "53300"]);
const CODIGOS_POSTGRES_REINTENTABLES = new Set(["40001", "40P01", "55P03", "57014"]);
const CLASE_CONEXION_POSTGRES = /^08[0-9A-Z]{3}$/;
/** Profundidad máxima al seguir `cause`: corta cualquier cadena de causas anormalmente larga. */
const PROFUNDIDAD_MAXIMA_CAUSAS = 5;

function esCodigoTransitorio(codigo: string): boolean {
  return (
    CODIGOS_DE_RED.has(codigo) ||
    CODIGOS_POSTGRES_NO_DISPONIBLE.has(codigo) ||
    CODIGOS_POSTGRES_REINTENTABLES.has(codigo) ||
    CLASE_CONEXION_POSTGRES.test(codigo)
  );
}

/** True si el error (o una de sus causas) es un fallo transitorio de la base o la red. Ver la lista arriba. */
export function esErrorTransitorio(error: unknown): boolean {
  let actual: unknown = error;
  for (let nivel = 0; nivel < PROFUNDIDAD_MAXIMA_CAUSAS && typeof actual === "object" && actual !== null; nivel += 1) {
    const codigo = (actual as { code?: unknown }).code;
    if (typeof codigo === "string" && esCodigoTransitorio(codigo)) return true;
    actual = (actual as { cause?: unknown }).cause;
  }
  return false;
}
