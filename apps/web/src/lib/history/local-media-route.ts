import { historyError } from "./responses";
import { verifyLocalMedia, type LocalMediaMethod } from "./local-media-signature";
import { logger } from "@/lib/log/logger";

/** Tamaño máximo de un medio aceptado por el adaptador local (bytes). */
export const LOCAL_MEDIA_MAX_BYTES = 256 * 1024 * 1024;

/** El adaptador `fs` solo está activo con MEDIA_STORAGE=fs (valor por defecto en local). */
export function localMediaEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.MEDIA_STORAGE ?? "fs") === "fs";
}

/**
 * Comprueba la firma de la URL local. Devuelve `null` si es válida, o la respuesta de error: 503 si
 * el secreto no está configurado (falla cerrada) y 403 si la firma falta, expiró o no coincide.
 */
export function rejectUnlessSigned(
  request: Request,
  method: LocalMediaMethod,
  objectKey: string,
  env: Record<string, string | undefined> = process.env,
): Response | null {
  const secret = env.MEDIA_HMAC_SECRET;
  if (!secret) {
    logger.error("media.local.signing_secret_missing", {});
    return historyError(503, "MEDIA_SIGNING_NOT_CONFIGURED", "Falta MEDIA_HMAC_SECRET.");
  }
  const url = new URL(request.url);
  const result = verifyLocalMedia({
    secret,
    method,
    objectKey,
    expires: url.searchParams.get("exp"),
    signature: url.searchParams.get("sig"),
    nowSeconds: Math.floor(Date.now() / 1000),
  });
  if (!result.ok) {
    logger.warn("media.local.signature_rejected", { method, code: result.code });
    return historyError(403, "FORBIDDEN", "Firma de medio no válida.");
  }
  return null;
}
