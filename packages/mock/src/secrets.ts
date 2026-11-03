import type { SecretsPort } from "@agency/core";
import { decryptDev, encryptDev, makeFingerprint } from "./crypto";

/**
 * SecretsPort simulado para modo mock.
 * Cifra con AES-256-GCM (misma lógica que producción, clave de desarrollo).
 */
export class DevSecretsPort implements SecretsPort {
  private store = new Map<string, string>();

  async get(ref: { organizationId: string; name: string }): Promise<string> {
    const key = `${ref.organizationId}:${ref.name}`;
    const encrypted = this.store.get(key);
    if (!encrypted) {
      throw new Error(`Secreto no encontrado: ${ref.name}`);
    }
    const parsed = JSON.parse(encrypted) as ReturnType<typeof encryptDev>;
    return decryptDev(parsed);
  }

  async set(
    ref: { organizationId: string; name: string },
    plaintext: string,
  ): Promise<void> {
    const key = `${ref.organizationId}:${ref.name}`;
    const encrypted = encryptDev(plaintext);
    this.store.set(key, JSON.stringify({ ...encrypted, fingerprint: makeFingerprint(plaintext) }));
  }

  fingerprint(
    ref: { organizationId: string; name: string },
  ): string | null {
    const key = `${ref.organizationId}:${ref.name}`;
    const encrypted = this.store.get(key);
    if (!encrypted) return null;
    try {
      return JSON.parse(encrypted).fingerprint ?? null;
    } catch {
      return null;
    }
  }
}
