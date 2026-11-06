import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";

/**
 * Acceso a /setup. Fuera de producción la página es libre (es solo lectura). En producción:
 * - sin SETUP_TOKEN configurado, la página no existe (404);
 * - con SETUP_TOKEN, hace falta `?token=` igual al valor, comparado en tiempo constante;
 * - sin token válido se muestra el formulario para introducirlo.
 */
export type SetupAccess = "allowed" | "token_required" | "not_found";

export function decideSetupAccess(
  env: { NODE_ENV?: string; SETUP_TOKEN?: string },
  provided: string | undefined,
): SetupAccess {
  if (env.NODE_ENV !== "production") return "allowed";
  const expected = env.SETUP_TOKEN;
  if (!expected) return "not_found";
  if (!provided) return "token_required";
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return "token_required";
  return timingSafeEqual(a, b) ? "allowed" : "token_required";
}
