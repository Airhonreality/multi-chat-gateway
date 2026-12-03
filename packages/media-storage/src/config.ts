import { randomBytes } from "node:crypto";
import { z } from "zod";
import { DEFAULT_FS_MEDIA_DIR, FsMediaStorage } from "./fs-storage";
import { S3MediaStorage } from "./s3-storage";
import type { MediaStorageAdapter } from "./types";

/** Origen por defecto de la app web para las URLs locales (igual que APP_URL en .env.example). */
export const DEFAULT_MEDIA_PUBLIC_BASE_URL = "http://localhost:3000";

/**
 * Variables de entorno del almacenamiento de medios. Ninguna es obligatoria con
 * `MEDIA_STORAGE=fs` (valor por defecto). Con `s3` son obligatorias bucket y claves.
 */
const MediaEnvSchema = z.object({
  MEDIA_STORAGE: z.enum(["fs", "s3"]).default("fs"),
  MEDIA_DIR: z.string().min(1).optional(),
  MEDIA_PUBLIC_BASE_URL: z.url().optional(),
  MEDIA_HMAC_SECRET: z.string().min(32).optional(),
  MEDIA_S3_ENDPOINT: z.url().optional(),
  MEDIA_S3_BUCKET: z.string().min(1).optional(),
  MEDIA_S3_REGION: z.string().min(1).default("auto"),
  MEDIA_S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  MEDIA_S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  MEDIA_S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("false"),
});

export type MediaEnv = z.output<typeof MediaEnvSchema>;

/** Error de configuración. El mensaje nombra la variable, nunca su valor. */
export class MediaConfigError extends Error {
  readonly variable: string;
  constructor(variable: string, reason: string) {
    super(`Configuración de medios: ${variable} ${reason}`);
    this.name = "MediaConfigError";
    this.variable = variable;
  }
}

/** Valida el entorno. Las cadenas vacías se tratan como no definidas. */
export function parseMediaEnv(env: Record<string, string | undefined>): MediaEnv {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("MEDIA_") && value !== undefined && value.trim() !== "") cleaned[key] = value.trim();
  }
  const parsed = MediaEnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const variable = String(issue?.path[0] ?? "MEDIA_*");
    throw new MediaConfigError(variable, "tiene un valor inválido");
  }
  return parsed.data;
}

/**
 * Crea el adaptador de medios según el entorno.
 *
 * - `MEDIA_STORAGE=fs` (defecto): `MEDIA_DIR` (defecto `./data/media`), `MEDIA_PUBLIC_BASE_URL`
 *   (defecto `http://localhost:3000`), `MEDIA_HMAC_SECRET` (si falta se genera uno efímero).
 * - `MEDIA_STORAGE=s3`: obligatorias `MEDIA_S3_BUCKET`, `MEDIA_S3_ACCESS_KEY_ID`,
 *   `MEDIA_S3_SECRET_ACCESS_KEY`. Opcionales `MEDIA_S3_ENDPOINT`, `MEDIA_S3_REGION` (defecto `auto`),
 *   `MEDIA_S3_FORCE_PATH_STYLE`.
 */
export function createMediaStorage(env: Record<string, string | undefined> = process.env): MediaStorageAdapter {
  const config = parseMediaEnv(env);

  if (config.MEDIA_STORAGE === "fs") {
    let hmacSecret = config.MEDIA_HMAC_SECRET;
    if (!hmacSecret) {
      // Cero configuración: secreto aleatorio por proceso. Las URLs locales dejan de valer al reiniciar.
      hmacSecret = randomBytes(32).toString("hex");
      console.warn("[media-storage] MEDIA_HMAC_SECRET no definido: se usa un secreto efímero (las URLs locales caducan al reiniciar).");
    }
    return new FsMediaStorage({
      rootDir: config.MEDIA_DIR ?? DEFAULT_FS_MEDIA_DIR,
      publicBaseUrl: config.MEDIA_PUBLIC_BASE_URL ?? DEFAULT_MEDIA_PUBLIC_BASE_URL,
      hmacSecret,
    });
  }

  if (!config.MEDIA_S3_BUCKET) throw new MediaConfigError("MEDIA_S3_BUCKET", "es obligatoria cuando MEDIA_STORAGE=s3");
  if (!config.MEDIA_S3_ACCESS_KEY_ID) throw new MediaConfigError("MEDIA_S3_ACCESS_KEY_ID", "es obligatoria cuando MEDIA_STORAGE=s3");
  if (!config.MEDIA_S3_SECRET_ACCESS_KEY) throw new MediaConfigError("MEDIA_S3_SECRET_ACCESS_KEY", "es obligatoria cuando MEDIA_STORAGE=s3");

  return new S3MediaStorage({
    bucket: config.MEDIA_S3_BUCKET,
    connection: {
      ...(config.MEDIA_S3_ENDPOINT ? { endpoint: config.MEDIA_S3_ENDPOINT } : {}),
      region: config.MEDIA_S3_REGION,
      accessKeyId: config.MEDIA_S3_ACCESS_KEY_ID,
      secretAccessKey: config.MEDIA_S3_SECRET_ACCESS_KEY,
      forcePathStyle: config.MEDIA_S3_FORCE_PATH_STYLE === "true",
    },
  });
}
