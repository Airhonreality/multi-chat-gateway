import { Buffer } from "node:buffer";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/*
 * Código de emparejamiento del gateway Baileys (D1). Es un token de un solo uso que recibe el gateway en
 * `GATEWAY_PAIRING_CODE`: la app lo pasa en el entorno al arrancarlo (gateway-arranque.ts); en el camino
 * avanzado sin lanzador, el operador lo pega en el comando. Contiene la URL de la app, la organización,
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

/**
 * Ruta del repositorio según el lanzador (`MCG_REPO_DIR`, D-17). Solo se acepta una ruta absoluta; si
 * falta (despliegue sin lanzador) devuelve null y los comandos quedan como antes, sin `cd`.
 */
export function rutaRepoDesdeEntorno(env: Record<string, string | undefined>): string | null {
  const ruta = env.MCG_REPO_DIR?.trim() ?? "";
  return ruta.startsWith("/") ? ruta : null;
}

/** Escapa una ruta para bash, zsh y fish: entre comillas simples; cada `'` se cierra, se escapa y se reabre. */
export function escaparRutaShell(ruta: string): string {
  return `'${ruta.replace(/'/g, `'\\''`)}'`;
}

function conRuta(comando: string, repoDir: string | null): string {
  return repoDir === null ? comando : `cd ${escaparRutaShell(repoDir)} && ${comando}`;
}

/** Comando único que el operador copia. `env` funciona igual en bash, zsh y fish. */
export function buildPairingCommand(code: string, repoDir: string | null = null): string {
  return conRuta(`env GATEWAY_PAIRING_CODE=${code} pnpm --filter gateway-baileys dev`, repoDir);
}

/** Comando de arranque sin código: para un gateway que ya está emparejado. */
export function buildStartCommand(repoDir: string | null): string {
  return conRuta("pnpm --filter gateway-baileys dev", repoDir);
}

/**
 * Decide si se ofrece el comando de arranque (CG-16, P-01). Funciona si la app conoce la carpeta del
 * proyecto (el lanzador la pasa en `MCG_REPO_DIR`), o si el gateway ya envió un latido alguna vez (hay
 * configuración previa). En cualquier otro caso (equipo nuevo, sin lanzador) no se ofrece: fallaría.
 */
export function puedeOfrecerComandoDeArranque(
  gateway: { lastHeartbeatText: string | null } | null,
  repoDir: string | null,
): boolean {
  return repoDir !== null || (gateway !== null && gateway.lastHeartbeatText !== null);
}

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

/*
 * Código de dispositivo (ADR-017). Sustituye al comando con GATEWAY_PAIRING_CODE en el camino normal: el
 * gateway pide un código corto, lo muestra en su salida y la web lo aprueba con la sesión de administrador.
 * Solo se guarda el hash (sha256) del código normalizado. El alfabeto omite 0, O, 1, I y L para que se lea sin
 * confusión: quedan 31 símbolos y 8 posiciones, unos 40 bits. Con caducidad de 10 min y límite de pendientes
 * no es adivinable en la práctica.
 */

export const DEVICE_CODE_TTL_MS = 10 * 60 * 1000;
export const DEVICE_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** Mayor múltiplo de la base que cabe en un byte: los bytes por encima se descartan (sin sesgo). */
const DEVICE_CODE_BYTE_LIMIT = Math.floor(256 / DEVICE_CODE_ALPHABET.length) * DEVICE_CODE_ALPHABET.length;
export const DEVICE_CODE_LENGTH = 8;
/** Códigos pendientes (no aprobados ni caducados) que puede tener una organización a la vez. */
export const DEVICE_CODE_MAX_PENDING = 5;
/** Intentos de aprobación fallidos dentro de la ventana antes de bloquear las aprobaciones. */
export const APPROVAL_MAX_FAILURES = 5;
export const APPROVAL_WINDOW_MS = 10 * 60 * 1000;

const DEVICE_CODE_RE = new RegExp(`^[${DEVICE_CODE_ALPHABET}]{${DEVICE_CODE_LENGTH}}$`);

/** Genera un código nuevo en formato ABCD-EFGH. `bytes` se inyecta para las pruebas. */
export function newDeviceCode(bytes: (n: number) => Buffer = randomBytes): string {
  // Muestreo por rechazo: 31 símbolos no dividen a 256, así que `byte % 31` sesgaría la distribución.
  let out = "";
  for (let rondas = 0; out.length < DEVICE_CODE_LENGTH; rondas++) {
    if (rondas > 16) throw new Error("newDeviceCode: fuente de aleatoriedad sin bytes válidos");
    for (const b of bytes(DEVICE_CODE_LENGTH * 2)) {
      if (b < DEVICE_CODE_BYTE_LIMIT && out.length < DEVICE_CODE_LENGTH) out += DEVICE_CODE_ALPHABET[b % DEVICE_CODE_ALPHABET.length];
    }
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/**
 * Normaliza lo que escribe el operador: mayúsculas, sin espacios ni guiones. Devuelve la forma ABCD-EFGH, o
 * null si no es un código posible (longitud o caracteres fuera del alfabeto).
 */
export function normalizeDeviceCode(input: string): string | null {
  const plain = input.toUpperCase().replace(/[\s-]/g, "");
  if (!DEVICE_CODE_RE.test(plain)) return null;
  return `${plain.slice(0, 4)}-${plain.slice(4)}`;
}

/** Hash (sha256, hex) del código normalizado. Es lo único que se guarda en la base. */
export function hashDeviceCode(code: string): string {
  const normalized = normalizeDeviceCode(code);
  if (normalized === null) throw new Error("hashDeviceCode: código con forma no válida");
  return createHash("sha256").update(normalized.replace("-", ""), "utf8").digest("hex");
}

/**
 * Referencia no secreta de una solicitud pendiente, para listarla sin revelar el código. Se deriva del id de
 * la fila, no del código, así que no permite aprobar nada. Ejemplo: "REF-3F9A21C4".
 */
export function referenciaDispositivo(requestId: string): string {
  return `REF-${requestId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

/** Estado de una solicitud de código para el gateway (sondeo). */
export type DeviceCodeStatus = "pending" | "expired" | "approved" | "used";

export function deviceCodeStatusOf(
  row: { expiresAt: Date; approvedAt: Date | null; consumedAt: Date | null },
  now: Date,
): DeviceCodeStatus {
  if (row.consumedAt !== null) return "used";
  if (row.approvedAt !== null) return "approved";
  return now.getTime() >= row.expiresAt.getTime() ? "expired" : "pending";
}

/** Ventana de intentos fallidos de aprobación. `bloqueadaHasta` es null si no hay bloqueo activo. */
export interface ApprovalFailures {
  count: number;
  windowStartedAt: string;
}

/** Devuelve la fecha en que se levanta el bloqueo, o null si las aprobaciones están abiertas. */
export function bloqueoDeAprobacion(failures: ApprovalFailures | null, now: Date): Date | null {
  if (failures === null) return null;
  const start = Date.parse(failures.windowStartedAt);
  if (now.getTime() - start >= APPROVAL_WINDOW_MS) return null;
  if (failures.count < APPROVAL_MAX_FAILURES) return null;
  return new Date(start + APPROVAL_WINDOW_MS);
}

/** Registra un intento fallido: abre una ventana nueva si la anterior ya venció. */
export function registrarFalloDeAprobacion(failures: ApprovalFailures | null, now: Date): ApprovalFailures {
  if (failures === null || now.getTime() - Date.parse(failures.windowStartedAt) >= APPROVAL_WINDOW_MS) {
    return { count: 1, windowStartedAt: now.toISOString() };
  }
  return { count: failures.count + 1, windowStartedAt: failures.windowStartedAt };
}
