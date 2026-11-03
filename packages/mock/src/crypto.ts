import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Cifrado AES-256-GCM para secretos de nivel 1 en modo desarrollo.
 * Mismo algoritmo que producción, con clave maestra derivable de
 * ENCRYPTION_MASTER_KEY (o una clave fija de desarrollo si falta).
 */
const MASTER_KEY_HEX = (() => {
  const b64 = process.env.ENCRYPTION_MASTER_KEY;
  if (!b64) {
    // Clave de desarrollo fija: 32 bytes. Nunca usarse en producción.
    return Buffer.from("dev-master-key-32-bytes-length!!").toString("hex");
  }
  try {
    return Buffer.from(b64, "base64").toString("hex");
  } catch {
    return Buffer.from("dev-master-key-32-bytes-length!!").toString("hex");
  }
})();

const MASTER_KEY = Buffer.from(MASTER_KEY_HEX, "hex");
const KEY_VERSION = 1;

export function encryptDev(plaintext: string): {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
} {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", MASTER_KEY, iv);
  cipher.setAAD(Buffer.from(String(KEY_VERSION), "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    keyVersion: KEY_VERSION,
  };
}

export function decryptDev({
  ciphertext,
  iv,
  authTag,
  keyVersion,
}: {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}): string {
  if (keyVersion !== KEY_VERSION) {
    throw new Error(`key_version ${keyVersion} no soportado (esperado ${KEY_VERSION})`);
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    MASTER_KEY,
    Buffer.from(iv, "base64"),
  );
  decipher.setAAD(Buffer.from(String(KEY_VERSION), "utf8"));
  decipher.setAuthTag(Buffer.from(authTag, "base64"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64")),
    decipher.final(),
  ]);
  return plain.toString("utf8");
}

export function makeFingerprint(secret: string): string {
  return secret.slice(-4);
}
