import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { decrypt, encrypt } from "./crypto";

/*
 * Emparejamiento por comando único (D1). Si el arranque trae GATEWAY_PAIRING_CODE y aún no hay
 * configuración local, canjea el código en la app y guarda la configuración en `<dataDir>/gateway.json`
 * (permisos 0600). Las variables de entorno siguen siendo válidas y tienen prioridad.
 *
 * Seguridad en reposo: el fichero NO está en claro. Se cifra con AES-256-GCM usando una clave derivada
 * (scrypt) de identificadores locales estables (machine-id, usuario, home). Así una copia del directorio
 * a otro equipo no revela el secreto compartido ni la clave de cifrado de la sesión. No protege frente a
 * un atacante que ya ejecute código como ese mismo usuario en esa máquina. Un fichero en claro de una
 * versión anterior se migra automáticamente al leerlo.
 *
 * El código de emparejamiento no se persiste: el servidor lo marca como usado al canjearlo.
 * El formato del código (base64url de un JSON con v: 1) es el de apps/web/src/app/canales/pairing-code.ts.
 * No se registran ni el código ni el secreto compartido.
 */

export const STORED_CONFIG_FILE = "gateway.json";

/** El fichero existe pero no puede descifrarse en este equipo (otra máquina, otro usuario o corrupto). */
export class StoredConfigUnreadableError extends Error {
  constructor(file: string) {
    super(
      `La configuración guardada (${file}) no se puede leer en este equipo. Bórrala y genera un comando nuevo en Canales.`,
    );
    this.name = "StoredConfigUnreadableError";
  }
}

function readMachineId(): string {
  for (const candidate of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    try {
      const value = fs.readFileSync(candidate, "utf8").trim();
      if (value.length > 0) return value;
    } catch {
      // no disponible en este sistema: se prueba la siguiente fuente
    }
  }
  return os.hostname();
}

/** Clave de la configuración local. Exportada solo para tests. */
export function localStoreKey(): Buffer {
  let username = "";
  try {
    username = os.userInfo().username;
  } catch {
    // entornos sin usuario resoluble: se deriva solo de la máquina
  }
  const material = [readMachineId(), username, os.homedir()].join("|");
  return scryptSync(material, "agency-gateway-store-v1", 32);
}

export interface StoredGatewayConfig {
  appUrl: string;
  gatewayId: string;
  organizationId: string;
  channelId: string;
  sharedSecret: string;
  /** Clave de 32 bytes en base64 para cifrar la sesión de WhatsApp. Se genera al emparejar. */
  encryptionKey: string;
}

export interface PairingCodeFields {
  u: string;
  o: string;
  g: string;
  t: string;
}

export function storedConfigPath(dataDir: string): string {
  return path.join(dataDir, STORED_CONFIG_FILE);
}

export function decodePairingCode(code: string): PairingCodeFields | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(code, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const p = parsed as Record<string, unknown>;
    if (p.v !== 1 || typeof p.u !== "string" || typeof p.o !== "string" || typeof p.g !== "string" || typeof p.t !== "string") {
      return null;
    }
    return { u: p.u, o: p.o, g: p.g, t: p.t };
  } catch {
    return null;
  }
}

const STORED_FIELDS = ["appUrl", "gatewayId", "organizationId", "channelId", "sharedSecret", "encryptionKey"] as const;

function parseStoredConfig(json: string): StoredGatewayConfig | null {
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null) return null;
  const c = parsed as Record<string, unknown>;
  if (!STORED_FIELDS.every((f) => typeof c[f] === "string" && (c[f] as string).length > 0)) return null;
  return c as unknown as StoredGatewayConfig;
}

/** Escribe la configuración cifrada con permisos 0600. */
export function writeStoredConfig(dataDir: string, stored: StoredGatewayConfig): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = storedConfigPath(dataDir);
  fs.writeFileSync(file, encrypt(localStoreKey(), JSON.stringify(stored)), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

/**
 * Lee la configuración guardada por un emparejamiento anterior.
 * Devuelve null si no existe. Lanza StoredConfigUnreadableError si existe pero no se puede descifrar.
 * Un fichero en claro (versión anterior) se acepta y se reescribe cifrado.
 */
export function readStoredConfig(dataDir: string): StoredGatewayConfig | null {
  const file = storedConfigPath(dataDir);
  let raw: Buffer;
  try {
    raw = fs.readFileSync(file);
  } catch {
    return null;
  }
  if (raw.length === 0) throw new StoredConfigUnreadableError(file);

  // Migración: versión anterior en claro (JSON). Un cifrado cuyo IV empieza por "{" (1 de cada 256) también
  // empieza por 0x7b: solo es legado si el contenido entero es JSON válido; si no, se descifra abajo.
  if (raw[0] === 0x7b /* "{" */) {
    const legacy = safeParse(raw.toString("utf8"));
    if (legacy !== null) {
      writeStoredConfig(dataDir, legacy);
      return legacy;
    }
  }

  try {
    const stored = parseStoredConfig(decrypt(localStoreKey(), raw));
    if (stored === null) throw new StoredConfigUnreadableError(file);
    return stored;
  } catch {
    throw new StoredConfigUnreadableError(file);
  }
}

function safeParse(json: string): StoredGatewayConfig | null {
  try {
    return parseStoredConfig(json);
  } catch {
    return null;
  }
}

/** Mensajes de error del canje, por estado HTTP. Accionables para el operador. */
function pairingErrorMessage(status: number, body: string): string {
  let code = "";
  try {
    code = (JSON.parse(body) as { code?: string }).code ?? "";
  } catch {
    // cuerpo no JSON: se usa el estado
  }
  if (code === "PAIRING_EXPIRED" || status === 410) return "El comando de emparejamiento caducó. Genera uno nuevo en Canales.";
  if (code === "PAIRING_USED" || status === 409) return "Este comando ya se usó. Genera uno nuevo en Canales.";
  return `No se pudo emparejar el gateway (HTTP ${status}). Genera un comando nuevo en Canales.`;
}

/**
 * Canjea el código y guarda la configuración. `fetchImpl` se inyecta para las pruebas. Si se pasa
 * `conservarClave`, la clave de cifrado de la sesión se mantiene (la sesión guardada sigue legible).
 */
export async function pairWithCode(
  code: string,
  dataDir: string,
  fetchImpl: typeof fetch = fetch,
  conservarClave?: string,
): Promise<StoredGatewayConfig> {
  const fields = decodePairingCode(code);
  if (!fields) throw new Error("GATEWAY_PAIRING_CODE no es válido. Genera un comando nuevo en Canales.");

  const response = await fetchImpl(`${fields.u.replace(/\/$/, "")}/api/gateway/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(pairingErrorMessage(response.status, text));

  const body = JSON.parse(text) as { gatewayId: string; organizationId: string; channelId: string; sharedSecret: string };
  const stored: StoredGatewayConfig = {
    appUrl: fields.u.replace(/\/$/, ""),
    gatewayId: body.gatewayId,
    organizationId: body.organizationId,
    channelId: body.channelId,
    sharedSecret: body.sharedSecret,
    encryptionKey: conservarClave ?? randomBytes(32).toString("base64"),
  };
  writeStoredConfig(dataDir, stored);
  return stored;
}

/**
 * Arranque: si hay código y no hay configuración local ni variables de configuración, empareja.
 * Devuelve qué ocurrió para el registro (sin datos sensibles).
 */
export async function ensurePaired(
  env: Record<string, string | undefined>,
  dataDir: string,
  fetchImpl: typeof fetch = fetch,
): Promise<"paired" | "stored" | "none"> {
  const code = env.GATEWAY_PAIRING_CODE?.trim();
  let guardada: StoredGatewayConfig | null = null;
  try {
    guardada = readStoredConfig(dataDir);
  } catch (error) {
    // Ilegible (p. ej. copiada de otro equipo): si hay código nuevo se re-empareja y se sobrescribe.
    // Si no, config.ts reporta el error solo cuando falte algún valor.
    if (!(error instanceof StoredConfigUnreadableError)) throw error;
  }
  // Con código nuevo para OTRO gateway (p. ej. el canal se creó de nuevo), la configuración guardada no
  // sirve: el núcleo respondería 401 a cada latido. Se canjea el código nuevo y se conserva la clave de
  // cifrado para que la sesión de WhatsApp guardada siga legible.
  const codigoParaOtroGateway = guardada !== null && code ? decodePairingCode(code)?.g !== guardada.gatewayId : false;
  if (guardada !== null && !codigoParaOtroGateway) return "stored";
  // Con configuración por variables no hace falta emparejar: se respetan las variables.
  if (!code || env.GATEWAY_ID) return "none";
  await pairWithCode(code, dataDir, fetchImpl, guardada?.encryptionKey);
  return "paired";
}
