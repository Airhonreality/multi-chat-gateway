import { Buffer } from "node:buffer";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/*
 * Código de emparejamiento del gateway Baileys (D1). Es un token de un solo uso que el operador pega
 * en la máquina local dentro de `GATEWAY_PAIRING_CODE`. Contiene la URL de la app, la organización,
 * el gateway y el token. Solo se guarda el hash del token; el código no se persiste en claro.
 *
 * El formato (base64url de un JSON con `v: 1`) lo decodifica también apps/gateway-baileys/src/pairing.ts.
 * Si cambia, cambia en ambos sitios.
 */

export const PAIRING_TTL_MS = 30 * 60 * 1000;

export interface PairingCodePayload {
  v: 1;
  /** URL pública de la app (APP_URL). */
  u: string;
  /** organizationId. */
  o: string;
  /** gatewayId. */
  g: string;
  /** Token de un solo uso (secreto). */
  t: string;
}

export function newPairingToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashPairingToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function pairingTokenMatches(token: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashPairingToken(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function encodePairingCode(fields: Omit<PairingCodePayload, "v">): string {
  const payload: PairingCodePayload = { v: 1, ...fields };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/** Devuelve el contenido del código o null si no tiene la forma esperada. No lanza. */
export function decodePairingCode(code: string): PairingCodePayload | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(code, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const p = parsed as Record<string, unknown>;
    if (p.v !== 1) return null;
    if (typeof p.u !== "string" || typeof p.o !== "string" || typeof p.g !== "string" || typeof p.t !== "string") return null;
    return { v: 1, u: p.u, o: p.o, g: p.g, t: p.t };
  } catch {
    return null;
  }
}

/** Comando único que el operador copia. `env` funciona igual en bash, zsh y fish. */
export function buildPairingCommand(code: string): string {
  return `env GATEWAY_PAIRING_CODE=${code} pnpm --filter gateway-baileys dev`;
}

/** Comando de arranque sin código: para un gateway que ya está emparejado. */
export const GATEWAY_START_COMMAND = "pnpm --filter gateway-baileys dev";

/** Registro guardado en app_settings (`gateway.<id>.pairing`). Sin valores en claro. */
export interface PairingRecord {
  organizationId: string;
  tokenHash: string;
  expiresAt: string;
  usedAt: string | null;
}

/** Estado del emparejamiento para la UI. */
export type PairingView =
  | { kind: "none" }
  | { kind: "pending"; expiresAt: string }
  | { kind: "expired" }
  | { kind: "used" };

export function pairingViewOf(record: PairingRecord | null, now: Date): PairingView {
  if (record === null) return { kind: "none" };
  if (record.usedAt !== null) return { kind: "used" };
  if (now.getTime() >= Date.parse(record.expiresAt)) return { kind: "expired" };
  return { kind: "pending", expiresAt: record.expiresAt };
}
