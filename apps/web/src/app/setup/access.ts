import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Acceso a /setup (docs/06, sección 3.2 paso 2).
 * - Con SETUP_TOKEN definido, el asistente exige el token. Se introduce una vez en el formulario de
 *   la página y el servidor responde con una cookie firmada (ver gate.ts), así el token no viaja en
 *   la URL ni en cada formulario.
 * - Sin SETUP_TOKEN: fuera de producción el asistente está libre; en producción no existe (404).
 * - Lanzador local (MCG_REPO_DIR, fuera de producción): no genera SETUP_TOKEN y el novato no puede
 *   introducirlo, así que no se exige aunque el .env.local lo tenga. La app solo escucha en localhost.
 *   En producción el token sigue siendo obligatorio.
 */
export type SetupAccess = "allowed" | "token_required" | "not_found";

/** ¿El asistente exige SETUP_TOKEN en este entorno? Único punto de decisión para página y acciones. */
export function setupTokenExigido(env: {
  NODE_ENV?: string | undefined;
  SETUP_TOKEN?: string | undefined;
  MCG_REPO_DIR?: string | undefined;
}): boolean {
  if (!env.SETUP_TOKEN) return false;
  const lanzadorLocal = env.NODE_ENV !== "production" && Boolean(env.MCG_REPO_DIR);
  return !lanzadorLocal;
}

export function decideSetupAccess(
  env: { NODE_ENV?: string | undefined; SETUP_TOKEN?: string | undefined; MCG_REPO_DIR?: string | undefined },
  gateOpen: boolean,
): SetupAccess {
  if (setupTokenExigido(env)) return gateOpen ? "allowed" : "token_required";
  return env.NODE_ENV === "production" ? "not_found" : "allowed";
}

/** Comparación en tiempo constante de dos cadenas. */
export function tokenMatches(expected: string, provided: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const SETUP_GATE_COOKIE = "agency_setup_gate";
/** Tiempo que dura la autorización del asistente tras introducir el token. */
export const SETUP_GATE_TTL_MS = 30 * 60 * 1000;

/** Valor de la cookie: `<expiración ms>.<HMAC-SHA256 hex>`. La clave es el propio SETUP_TOKEN. */
export function signGate(token: string, expiresAt: number): string {
  const mac = createHmac("sha256", token).update(`setup-gate:${expiresAt}`).digest("hex");
  return `${expiresAt}.${mac}`;
}

export function verifyGate(token: string, cookieValue: string | undefined, now: number): boolean {
  if (!cookieValue) return false;
  const [exp, mac] = cookieValue.split(".");
  const expiresAt = Number(exp);
  if (!exp || !mac || !Number.isFinite(expiresAt) || expiresAt <= now) return false;
  return tokenMatches(signGate(token, expiresAt).split(".")[1]!, mac);
}
