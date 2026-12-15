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

  /**
   * Foto cifrada del directorio. Las llamadas se encolan: nunca hay dos lecturas/escrituras a la vez
   * (creds.update, heartbeat y parado pueden solaparse). La escritura es atómica (temporal + rename),
   * así un corte a mitad no deja el fichero cifrado truncado.
   */
  snapshot(): Promise<void> {
    const run = this.queue.then(() => this.snapshotNow());
    this.queue = run.catch(() => undefined);
    return run;
  }

  private queue: Promise<void> = Promise.resolve();

  private async snapshotNow(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const entries = await fs.readdir(this.dir);
    const bundle: Record<string, string> = {};
    for (const name of entries) {
      const full = path.join(this.dir, name);
      try {
        const stat = await fs.stat(full);
        if (stat.isFile()) {
          bundle[name] = (await fs.readFile(full)).toString("base64");
        }
      } catch (error) {
        // Fichero borrado entre readdir y stat (Baileys borra claves usadas): se omite.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const ciphertext = encrypt(this.key, JSON.stringify(bundle));
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, ciphertext);
    await fs.rename(tmp, this.file);
  }

  /** Borra la sesión guardada (p. ej. tras desvincular el dispositivo desde el teléfono). */
  async clear(): Promise<void> {
    await fs.rm(this.file, { force: true });
  }
}
