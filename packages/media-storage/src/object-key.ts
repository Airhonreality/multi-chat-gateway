import { MediaObjectKey } from "@agency/contracts";

/**
 * Valida una clave de objeto (`media/<orgId>/<sha256>`) antes de cualquier E/S.
 * El regex del contrato no admite `/`, `.` ni `..`, así que bloquea el path traversal
 * tanto en el adaptador fs como en el bucket.
 */
export function assertObjectKey(objectKey: string): string {
  const parsed = MediaObjectKey.safeParse(objectKey);
  if (!parsed.success) {
    throw new InvalidObjectKeyError(objectKey);
  }
  return parsed.data;
}

export class InvalidObjectKeyError extends Error {
  constructor(objectKey: string) {
    // No incluimos la clave completa en el mensaje: podría venir de entrada no confiable.
    super(`Clave de medio inválida (se esperaba media/<orgId>/<sha256>, longitud ${String(objectKey).length})`);
    this.name = "InvalidObjectKeyError";
  }
}
