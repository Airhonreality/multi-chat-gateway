/**
 * Redacción de logs (E12, hallazgo D). Ningún log debe contener tokens, claves, cabeceras de
 * autorización ni teléfonos completos. Se aplica a claves de objetos (por nombre del campo) y a
 * cadenas (por patrón). Es una función pura para poder probarla sin servidor.
 */

export const REDACTED = "[REDACTADO]";

/** Nombres de campo cuyo valor nunca se registra. Se comparan en minúsculas, sin guiones ni guiones bajos. */
const SENSITIVE_KEY_PARTS = [
  "token",
  "secret",
  "password",
  "passwd",
  "apikey",
  "authorization",
  "cookie",
  "ciphertext",
  "signature",
  "privatekey",
  "masterkey",
];

const SENSITIVE_EXACT_KEYS = new Set(["key", "auth", "credentials"]);

export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_\s]/g, "");
  if (SENSITIVE_EXACT_KEYS.has(normalized)) return true;
  return SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part));
}

/** Cabecera Bearer o Basic, y prefijos conocidos de claves de proveedor. */
const TOKEN_PATTERNS: RegExp[] = [
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bAKIA[0-9A-Z]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{12,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
];

/**
 * Candidatos a teléfono: un signo + opcional y 9 o más dígitos con separadores habituales.
 * Los lookaround excluyen UUID y hashes hexadecimales (sus bloques van pegados a letras o guiones).
 */
const PHONE_CANDIDATE = /(?<![0-9A-Za-z_-])\+?\d(?:[\d\s().-]{6,}\d)(?![0-9A-Za-z_-])/g;

/** Deja visibles solo los 2 últimos dígitos, suficiente para distinguir en soporte. */
function maskPhone(candidate: string): string {
  const digits = candidate.replace(/\D/g, "");
  if (digits.length < 9) return candidate;
  return `+${"*".repeat(Math.max(0, digits.length - 2))}${digits.slice(-2)}`;
}

/** Redacta una cadena: tokens por patrón y teléfonos completos. */
export function redactString(input: string): string {
  let out = input;
  for (const pattern of TOKEN_PATTERNS) {
    out = out.replace(pattern, REDACTED);
  }
  out = out.replace(PHONE_CANDIDATE, (match) => maskPhone(match));
  return out;
}

/** Redacta cualquier valor de forma recursiva. No modifica el original. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[PROFUNDIDAD_LIMITADA]";
  if (typeof value === "string") return redactString(value);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message) };
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    out[key] = isSensitiveKey(key) ? REDACTED : redact(child, depth + 1);
  }
  return out;
}
