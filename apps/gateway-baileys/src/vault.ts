import * as fs from "node:fs/promises";
import * as path from "node:path";
import { decrypt, encrypt } from "./crypto";

/**
 * Vault de sesión: serializa el directorio de auth de Baileys (creds.json + keys-*.json) en un
 * único fichero cifrado con AES-256-GCM usando GATEWAY_ENCRYPTION_KEY.
 * Al arrancar se restaura el directorio para que Baileys lo lea; periódicamente se vuelve a
 * cifrar para conservar las claves generadas durante la sesión.
 */
export class SessionVault {
  constructor(
    private readonly dir: string,
    private readonly file: string,
    private readonly key: Buffer,
  ) {}

  async exists(): Promise<boolean> {
    try {
      await fs.access(this.file);
      return true;
    } catch {
      return false;
    }
  }

  async restore(): Promise<void> {
    if (!(await this.exists())) return;
    const ciphertext = await fs.readFile(this.file);
    const json = decrypt(this.key, ciphertext);
    const bundle = JSON.parse(json) as Record<string, string>;
    await fs.mkdir(this.dir, { recursive: true });
    for (const [name, content] of Object.entries(bundle)) {
      await fs.writeFile(path.join(this.dir, name), Buffer.from(content, "base64"));
    }
  }

  async snapshot(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const entries = await fs.readdir(this.dir);
    const bundle: Record<string, string> = {};
    for (const name of entries) {
      const full = path.join(this.dir, name);
      const stat = await fs.stat(full);
      if (stat.isFile()) {
        bundle[name] = (await fs.readFile(full)).toString("base64");
      }
    }
    const ciphertext = encrypt(this.key, JSON.stringify(bundle));
    await fs.writeFile(this.file, ciphertext);
  }
}
