import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-hub-signature-256";

export type SignatureFailure = "SIGNATURE_MISSING" | "SIGNATURE_MALFORMED" | "SIGNATURE_MISMATCH";

const SIGNATURE_RE = /^sha256=([0-9a-f]{64})$/;

/** Busca una cabecera sin distinguir mayúsculas (Meta envía el nombre en minúsculas o en formato canónico). */
export function getHeader(headers: Record<string, string | undefined>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/** HMAC-SHA256 del cuerpo crudo (bytes UTF-8 exactos recibidos), en hexadecimal. */
export function computeSignature(appSecret: string, rawBody: string | Uint8Array): string {
  return "sha256=" + createHmac("sha256", appSecret).update(rawBody).digest("hex");
}

/**
 * Verifica X-Hub-Signature-256 contra el cuerpo crudo. Rechaza cabeceras ausentes,
 * con formato distinto de `sha256=<64 hex minúsculas>` y firmas que no coinciden.
 * La comparación es en tiempo constante (crypto.timingSafeEqual).
 *
 * Meta no incluye marca de tiempo en la firma, así que no hay ventana de tiempo
 * criptográfica: la protección frente a repeticiones es la idempotencia por id de mensaje.
 */
export function verifyMetaSignature(
  headers: Record<string, string | undefined>,
  rawBody: string | Uint8Array,
  appSecret: string,
): { ok: true } | { ok: false; code: SignatureFailure } {
  if (!appSecret) return { ok: false, code: "SIGNATURE_MISSING" };
  const header = getHeader(headers, SIGNATURE_HEADER);
  if (header === undefined || header === "") return { ok: false, code: "SIGNATURE_MISSING" };
  const match = SIGNATURE_RE.exec(header);
  if (!match) return { ok: false, code: "SIGNATURE_MALFORMED" };

  const received = Buffer.from(match[1]!, "hex");
  const expected = Buffer.from(computeSignature(appSecret, rawBody).slice("sha256=".length), "hex");
  if (received.length !== expected.length) return { ok: false, code: "SIGNATURE_MISMATCH" };
  return timingSafeEqual(received, expected) ? { ok: true } : { ok: false, code: "SIGNATURE_MISMATCH" };
}

/** Comparación en tiempo constante de dos cadenas (se comparan sus digests para igualar longitudes). */
export function safeEqualStrings(a: string, b: string): boolean {
  const ha = createHmac("sha256", "subscription-compare").update(a).digest();
  const hb = createHmac("sha256", "subscription-compare").update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}
