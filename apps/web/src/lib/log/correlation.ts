import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/**
 * Identificador de correlación (E13, calidad). Cada petición HTTP (proxy.ts) y cada invocación de
 * un job de Inngest (app/api/inngest) corre dentro de `runWithCorrelation`. Todas las líneas que
 * emite `logger` durante esa ejecución llevan el mismo `correlation_id`, aunque pasen por funciones
 * async intermedias (AsyncLocalStorage).
 */

/** Cabecera de entrada y de salida (`X-Request-Id`). HTTP no distingue mayúsculas en cabeceras. */
export const CORRELATION_HEADER = "x-request-id";
export const CORRELATION_RESPONSE_HEADER = "X-Request-Id";

/**
 * Un id entrante solo se acepta si tiene forma segura (sin espacios ni saltos de línea): así no
 * se puede inyectar texto arbitrario en los logs. Cualquier otro valor se sustituye por uno nuevo.
 */
const VALID_ID = /^[A-Za-z0-9._:-]{8,128}$/;

export function isValidCorrelationId(value: unknown): value is string {
  return typeof value === "string" && VALID_ID.test(value);
}

export function newCorrelationId(): string {
  return randomUUID();
}

/** Usa la cabecera `X-Request-Id` si es válida; si no, genera uno nuevo. */
export function correlationIdFrom(headers: { get(name: string): string | null }): string {
  const incoming = headers.get(CORRELATION_HEADER);
  return isValidCorrelationId(incoming) ? incoming : newCorrelationId();
}

const storage = new AsyncLocalStorage<{ correlationId: string }>();

/** Ejecuta `fn` con `correlationId` activo para todos los logs que se emitan dentro. */
export function runWithCorrelation<T>(correlationId: string, fn: () => T): T {
  return storage.run({ correlationId }, fn);
}

export function currentCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}
