import { MediaObjectKey } from "@agency/contracts";

/**
 * Claves de medios (`media/<organizationId>/<sha256>`, docs/08 §3.4). Lógica pura, usable en
 * servidor y en cliente. La validación es la del contrato (`MediaObjectKey`) más el rechazo de
 * segmentos vacíos o de recorrido (`.`, `..`) antes de unirlos.
 */

export const MEDIA_ROUTE_PREFIX = "/api/media";

export type MediaKeyParse =
  | { ok: true; objectKey: MediaObjectKey; organizationId: string; sha256: string }
  | { ok: false; reason: "INVALID_KEY" };

/** Une los segmentos de una ruta catch-all y valida la forma de la clave. */
export function parseMediaKey(segments: readonly string[]): MediaKeyParse {
  if (segments.length === 0 || segments.some((s) => s === "" || s === "." || s === "..")) {
    return { ok: false, reason: "INVALID_KEY" };
  }
  const key = segments.join("/");
  const parsed = MediaObjectKey.safeParse(key);
  if (!parsed.success) return { ok: false, reason: "INVALID_KEY" };
  const [, organizationId, sha256] = key.split("/");
  return { ok: true, objectKey: parsed.data, organizationId: organizationId!, sha256: sha256! };
}

/** URL pública (relativa) con la que el navegador pide un medio. Redirige a una URL firmada. */
export function mediaUrlFor(objectKey: string): string {
  return `${MEDIA_ROUTE_PREFIX}/${objectKey}`;
}

/** true si la clave pertenece a la organización indicada (comparación sin distinguir mayúsculas). */
export function mediaKeyBelongsTo(objectKey: string, organizationId: string): boolean {
  const owner = objectKey.split("/")[1];
  return owner !== undefined && owner.toLowerCase() === organizationId.toLowerCase();
}
