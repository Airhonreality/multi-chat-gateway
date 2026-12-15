import { createHash } from "node:crypto";

/*
 * Hash de contenido de las configuraciones. Mismo algoritmo que packages/db (agent-config.ts):
 * JSON con claves ordenadas y SHA-256. Así el hash de una definición ya publicada coincide con
 * el que calcula el repositorio y la comparación por contenido es fiable.
 */

/** Serialización determinista: claves ordenadas y sin campos undefined. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(",")}]`;
  const registro = value as Record<string, unknown>;
  const entries = Object.keys(registro)
    .sort()
    .filter((k) => registro[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(registro[k])}`);
  return `{${entries.join(",")}}`;
}

export function contentHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}
