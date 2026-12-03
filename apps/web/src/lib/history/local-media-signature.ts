import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

/**
 * Firma de URLs del adaptador `fs` (MEDIA_STORAGE=fs, docs/08 §13.1). Solo servidor.
 *
 * Cadena firmada: `${METHOD}\n${objectKey}\n${expiresAt}` con HMAC-SHA256 (hex) y el secreto
 * `MEDIA_HMAC_SECRET`. La URL lleva `?exp=<unix segundos>&sig=<hex>`. El adaptador de
 * `packages/media-storage` debe firmar exactamente esta cadena (mismo método HTTP que usará el cliente).
 */

export type LocalMediaMethod = "GET" | "PUT";

/** Vida máxima aceptada de una URL firmada local, en segundos. */
export const LOCAL_MEDIA_MAX_TTL_SECONDS = 3600;

export function localMediaCanonical(method: LocalMediaMethod, objectKey: string, expiresAt: number): string {
  return `${method}\n${objectKey}\n${expiresAt}`;
}

export function signLocalMedia(secret: string, method: LocalMediaMethod, objectKey: string, expiresAt: number): string {
  return createHmac("sha256", secret).update(localMediaCanonical(method, objectKey, expiresAt)).digest("hex");
}

export type LocalMediaVerification =
  | { ok: true }
  | { ok: false; code: "MALFORMED" | "EXPIRED" | "TOO_LONG" | "BAD_SIGNATURE" };

export interface VerifyLocalMediaInput {
  secret: string;
  method: LocalMediaMethod;
  objectKey: string;
  expires: string | null;
  signature: string | null;
  /** Instante actual en unix segundos. */
  nowSeconds: number;
}

/** Verifica una URL firmada. Comparación en tiempo constante; expiración y vida máxima acotadas. */
export function verifyLocalMedia(input: VerifyLocalMediaInput): LocalMediaVerification {
  const { expires, signature } = input;
  if (!expires || !signature || !/^\d{1,12}$/.test(expires) || !/^[0-9a-f]{64}$/.test(signature)) {
    return { ok: false, code: "MALFORMED" };
  }
  const expiresAt = Number(expires);
  if (expiresAt <= input.nowSeconds) return { ok: false, code: "EXPIRED" };
  if (expiresAt - input.nowSeconds > LOCAL_MEDIA_MAX_TTL_SECONDS) return { ok: false, code: "TOO_LONG" };

  const expected = Buffer.from(signLocalMedia(input.secret, input.method, input.objectKey, expiresAt), "hex");
  const received = Buffer.from(signature, "hex");
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return { ok: false, code: "BAD_SIGNATURE" };
  }
  return { ok: true };
}
