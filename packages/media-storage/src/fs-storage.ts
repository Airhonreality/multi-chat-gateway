import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { MediaUploadPlanResult } from "@agency/core";
import { assertObjectKey } from "./object-key";
import { LOCAL_MEDIA_PATH, signLocalRead, signLocal } from "./local-url";
import type { MediaStorageAdapter } from "./types";

/** Vida nominal de las URLs de subida planificadas (15 min, igual que S3). */
export const LOCAL_UPLOAD_TTL_SECONDS = 15 * 60;

export interface FsMediaStorageOptions {
  /** Directorio raíz de los objetos. Por defecto `./data/media` (relativo al cwd). */
  rootDir?: string;
  /** Origen público de la app web, p. ej. `http://localhost:3000`. Sin barra final. */
  publicBaseUrl: string;
  /** Secreto HMAC para firmar las URLs de lectura locales. */
  hmacSecret: string;
  /** Reloj inyectable para tests. Devuelve milisegundos. */
  now?: () => number;
}

export const DEFAULT_FS_MEDIA_DIR = "./data/media";

/**
 * Adaptador local para desarrollo: guarda los objetos como archivos bajo `rootDir`.
 *
 * - Clave `media/<orgId>/<sha256>` -> archivo `<rootDir>/media/<orgId>/<sha256>`.
 * - Escritura atómica: se escribe un temporal en el mismo directorio y se renombra.
 * - Subida: `planUpload` devuelve `mode: "local"` con una URL PUT firmada
 *   (`?exp=..&sig=..`, caduca en LOCAL_UPLOAD_TTL_SECONDS) que atiende el endpoint de la app web.
 * - Lectura: `readUrl` devuelve `${publicBaseUrl}/api/media-local/${objectKey}?exp=..&sig=..`
 *   (GET), firmada con HMAC y con expiración. Verificar con `verifyLocalReadSignature`.
 */
export class FsMediaStorage implements MediaStorageAdapter {
  private readonly rootDir: string;
  private readonly publicBaseUrl: string;
  private readonly hmacSecret: string;
  private readonly now: () => number;

  constructor(options: FsMediaStorageOptions) {
    this.rootDir = resolve(options.rootDir ?? DEFAULT_FS_MEDIA_DIR);
    this.publicBaseUrl = options.publicBaseUrl.replace(/\/+$/, "");
    this.hmacSecret = options.hmacSecret;
    this.now = options.now ?? Date.now;
  }

  /** Ruta absoluta del archivo de una clave. Valida la clave y comprueba que queda dentro de la raíz. */
  private pathFor(objectKey: string): string {
    assertObjectKey(objectKey);
    const target = resolve(join(this.rootDir, objectKey));
    if (!target.startsWith(this.rootDir + sep)) {
      // Defensa en profundidad: el regex ya impide `..`, pero no dejamos nada al azar.
      throw new Error("Ruta de medio fuera del directorio raíz");
    }
    return target;
  }

  private localUrl(objectKey: string): string {
    return `${this.publicBaseUrl}${LOCAL_MEDIA_PATH}/${objectKey}`;
  }

  async exists(objectKey: string): Promise<boolean> {
    const path = this.pathFor(objectKey);
    try {
      const info = await stat(path);
      return info.isFile();
    } catch (error) {
      if (isNodeError(error, "ENOENT")) return false;
      throw error;
    }
  }

  async planUpload(objectKey: string, _input: { fileSize: number; mimeType: string }): Promise<MediaUploadPlanResult> {
    assertObjectKey(objectKey);
    if (await this.exists(objectKey)) {
      return { alreadyStored: true, mode: null, uploadId: null, partSize: null, parts: [] };
    }
    const exp = Math.floor(this.now() / 1000) + LOCAL_UPLOAD_TTL_SECONDS;
    const sig = signLocal(this.hmacSecret, "PUT", objectKey, exp);
    return {
      alreadyStored: false,
      mode: "local",
      uploadId: null,
      partSize: null,
      parts: [
        {
          partNumber: 1,
          url: `${this.localUrl(objectKey)}?exp=${exp}&sig=${sig}`,
          expiresAt: new Date(exp * 1000).toISOString(),
        },
      ],
    };
  }

  /** En local no hay multipart: la subida es una sola escritura atómica. */
  async abortUpload(_objectKey: string, _uploadId: string | null): Promise<void> {
    return;
  }

  async completeUpload(objectKey: string, _input: { uploadId: string | null; parts: Array<{ partNumber: number; etag: string }> }): Promise<void> {
    assertObjectKey(objectKey);
  }

  async readUrl(objectKey: string, ttlSeconds: number): Promise<string> {
    assertObjectKey(objectKey);
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) {
      throw new RangeError("ttlSeconds debe ser un entero positivo");
    }
    const exp = Math.floor(this.now() / 1000) + ttlSeconds;
    const sig = signLocalRead(this.hmacSecret, objectKey, exp);
    return `${this.localUrl(objectKey)}?exp=${exp}&sig=${sig}`;
  }

  async delete(objectKey: string): Promise<void> {
    const path = this.pathFor(objectKey);
    await rm(path, { force: true });
  }

  /**
   * Escribe bytes de forma atómica: temporal en el mismo directorio + rename.
   * Un lector nunca ve un archivo a medio escribir, y un fallo deja el temporal, que se borra.
   */
  async writeLocal(objectKey: string, bytes: Uint8Array): Promise<void> {
    const target = this.pathFor(objectKey);
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(tmp, bytes, { flag: "wx" });
      await rename(tmp, target);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  /** Lee los bytes que sirve el endpoint local. Devuelve null si el objeto no existe. */
  async readLocal(objectKey: string): Promise<Uint8Array | null> {
    const path = this.pathFor(objectKey);
    try {
      return new Uint8Array(await readFile(path));
    } catch (error) {
      if (isNodeError(error, "ENOENT")) return null;
      throw error;
    }
  }

  async getBytes(objectKey: string): Promise<Uint8Array> {
    const bytes = await this.readLocal(objectKey);
    if (bytes === null) throw new Error(`Medio no encontrado en almacenamiento local`);
    return bytes;
  }

  async putBytes(objectKey: string, bytes: Uint8Array, _meta: { mimeType: string }): Promise<void> {
    // El almacenamiento local no guarda metadatos: el tipo MIME vive en la base de datos.
    await this.writeLocal(objectKey, bytes);
  }
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && (error as { code?: unknown }).code === code;
}
