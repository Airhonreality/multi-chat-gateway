import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

/*
 * Cifrado de secretos de nivel 1 (docs/06, sección 4). AES-256-GCM con IV aleatorio de 96 bits por
 * registro, `key_version` y huella. Módulo puro: la clave maestra entra por parámetro; este módulo
 * no lee variables de entorno ni tiene clave de desarrollo.
 *
 * AAD = organización, nombre del secreto y versión de clave. Así un ciphertext copiado a otra fila
 * (otra organización o otro nombre) no descifra.
 *
 * Huella: HMAC-SHA256 con la clave maestra, truncado a 8 hex. Permite comparar y mostrar en la UI
 * sin revelar el valor (no es el sufijo en claro: con valores cortos, el sufijo revelaría casi todo).
 */

export const KEY_VERSION = 1;
export const MASTER_KEY_BYTES = 32;

export interface EncryptedValue {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion: number;
  fingerprint: string;
}

/** Decodifica la clave maestra (base64 canónico de 32 bytes). Lanza si no cumple. */
export function parseMasterKey(base64: string | undefined): Buffer {
  if (!base64) throw new Error("ENCRYPTION_MASTER_KEY no está definida");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error("ENCRYPTION_MASTER_KEY no es base64");
  const key = Buffer.from(base64, "base64");
  if (key.length !== MASTER_KEY_BYTES) {
    throw new Error(`ENCRYPTION_MASTER_KEY debe decodificar a ${MASTER_KEY_BYTES} bytes`);
  }
  return key;
}

function aad(organizationId: string, name: string, keyVersion: number): Buffer {
  return Buffer.from(`${organizationId}|${name}|v${keyVersion}`, "utf8");
}

export function fingerprintOf(masterKey: Buffer, plaintext: string): string {
  return createHmac("sha256", masterKey).update("fingerprint:v1:").update(plaintext, "utf8").digest("hex").slice(0, 8);
}

export function encryptSecret(
  masterKey: Buffer,
  input: { organizationId: string; name: string; plaintext: string },
): EncryptedValue {
  if (masterKey.length !== MASTER_KEY_BYTES) throw new Error("clave maestra con longitud incorrecta");
  if (input.plaintext.length === 0) throw new Error("el secreto no puede estar vacío");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
  cipher.setAAD(aad(input.organizationId, input.name, KEY_VERSION));
  const ciphertext = Buffer.concat([cipher.update(input.plaintext, "utf8"), cipher.final()]);
  return {
    ciphertext,
    iv,
    authTag: cipher.getAuthTag(),
    keyVersion: KEY_VERSION,
    fingerprint: fingerprintOf(masterKey, input.plaintext),
  };
}

/** Descifra; lanza si la clave, el AAD o el texto cifrado no coinciden (GCM autentica). */
export function decryptSecret(
  masterKey: Buffer,
  input: { organizationId: string; name: string; ciphertext: Buffer; iv: Buffer; authTag: Buffer; keyVersion: number },
): string {
  if (input.keyVersion !== KEY_VERSION) {
    throw new Error(`key_version ${input.keyVersion} no soportado (esperado ${KEY_VERSION})`);
  }
  const decipher = createDecipheriv("aes-256-gcm", masterKey, input.iv);
  decipher.setAAD(aad(input.organizationId, input.name, input.keyVersion));
  decipher.setAuthTag(input.authTag);
  return Buffer.concat([decipher.update(input.ciphertext), decipher.final()]).toString("utf8");
}
