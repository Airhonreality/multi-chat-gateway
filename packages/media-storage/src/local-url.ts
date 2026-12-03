import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Firma y verificación de URLs de lectura del adaptador local (`fs`).
 *
 * Formato de la URL de lectura:
 *   `${publicBaseUrl}/api/media-local/${objectKey}?exp=<unix_segundos>&sig=<hex_hmac_sha256>`
 * con `sig = HMAC_SHA256(secret, "GET\n" + objectKey + "\n" + exp)`.
 *
 * Subida (PUT): mismo formato con `sig = HMAC_SHA256(secret, "PUT\n" + objectKey + "\n" + exp)`.
 * El endpoint (apps/web) debe llamar a `verifyLocalRequest` antes de aceptar o servir el archivo.
 */

/** Ruta base del endpoint de medios locales dentro de la app web. */
export const LOCAL_MEDIA_PATH = "/api/media-local";

/** Método HTTP firmado. La subida (PUT) y la lectura (GET) llevan firmas distintas. */
export type LocalMethod = "GET" | "PUT";

function signPayload(secret: string, method: LocalMethod, objectKey: string, exp: number): string {
  return createHmac("sha256", secret).update(`${method}\n${objectKey}\n${exp}`).digest("hex");
}

/** Firma una petición local (método, clave y expiración). Devuelve el valor de `sig`. */
export function signLocal(secret: string, method: LocalMethod, objectKey: string, exp: number): string {
  return signPayload(secret, method, objectKey, exp);
}

/** Firma una lectura. Devuelve el valor de `sig` para la query string. */
export function signLocalRead(secret: string, objectKey: string, exp: number): string {
  return signPayload(secret, "GET", objectKey, exp);
}

/**
 * Comprueba firma y expiración de una petición local (GET o PUT). Comparación en tiempo constante.
 * El endpoint de la app web usa esta función para `/api/media-local` en ambos métodos.
 */
export function verifyLocalRequest(input: {
  secret: string;
  method: LocalMethod;
  objectKey: string;
  exp: number;
  sig: string;
  nowSeconds?: number;
}): boolean {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(input.exp) || input.exp < now) return false;
  const expected = Buffer.from(signLocal(input.secret, input.method, input.objectKey, input.exp), "utf8");
  const received = Buffer.from(input.sig, "utf8");
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

/**
 * Comprueba firma y expiración de una lectura local. Usa comparación en tiempo constante.
 * `nowSeconds` es inyectable para tests.
 */
export function verifyLocalReadSignature(
  secret: string,
  objectKey: string,
  exp: number,
  sig: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!Number.isSafeInteger(exp) || exp < nowSeconds) return false;
  const expected = Buffer.from(signLocalRead(secret, objectKey, exp), "utf8");
  const received = Buffer.from(sig, "utf8");
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}
