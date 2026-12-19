import { createHash } from "node:crypto";
import type { MediaUploadPlan } from "@agency/contracts";
import { InfraError, type HistoryCore } from "../protocol";

/**
 * Subida de medios (plan §13.1). El gateway pide un plan al núcleo, sube los bytes directamente
 * al almacenamiento con las URLs firmadas y, en multipart, cierra con `media/complete`.
 * En modo `local` hace un único PUT al endpoint que indica el núcleo, sin cierre.
 */

export interface ObjectUploader {
  /** PUT del cuerpo a la URL firmada. Devuelve el ETag de la respuesta, si lo hay. */
  put(url: string, body: Uint8Array, contentType: string): Promise<{ etag: string | null }>;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Por defecto, 60 s por PUT (GATEWAY_HISTORY_UPLOAD_TIMEOUT_MS). */
export const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;

function isTimeoutAbort(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === "TimeoutError";
}

/**
 * Uploader real con fetch. Cada PUT tiene un tiempo límite: al agotarse es un InfraError ("timeout de subida").
 * Errores 5xx/429 y de red también son de infraestructura (se reintentan sin penalizar el elemento).
 */
export function createFetchUploader(timeoutMs: number = DEFAULT_UPLOAD_TIMEOUT_MS): ObjectUploader {
  return {
    async put(url, body, contentType) {
      let response: Response;
      try {
        response = await fetch(url, {
          method: "PUT",
          headers: { "content-type": contentType },
          body: body as unknown as NonNullable<NonNullable<Parameters<typeof fetch>[1]>["body"]>,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (isTimeoutAbort(error)) throw new InfraError(`timeout de subida tras ${timeoutMs} ms`);
        throw new InfraError(`red al subir medio: ${String(error)}`);
      }
      if (!response.ok) {
        const transient = response.status >= 500 || response.status === 429;
        const message = `PUT de medio rechazado: ${response.status}`;
        throw transient ? new InfraError(message) : new Error(message);
      }
      return { etag: response.headers.get("etag") };
    },
  };
}

export interface UploadDeps {
  core: HistoryCore;
  uploader: ObjectUploader;
  sleep: (ms: number) => Promise<void>;
  /** Reintentos por parte (además del primer intento). */
  partRetries: number;
  retryBaseMs: number;
}

export interface UploadResult {
  objectKey: string;
  /** false si el núcleo ya tenía el objeto (deduplicación por sha256). */
  uploaded: boolean;
}

async function putWithRetry(
  deps: UploadDeps,
  url: string,
  body: Uint8Array,
  contentType: string,
): Promise<string | null> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= deps.partRetries; attempt += 1) {
    try {
      const { etag } = await deps.uploader.put(url, body, contentType);
      return etag;
    } catch (error) {
      lastError = error;
      // Solo se reintenta la infraestructura (red, tiempo límite, 5xx, 429). Un rechazo del almacén (4xx, p. ej. 422
      // por contenido distinto del sha256) no es transitorio: se lanza enseguida, sin repetir el PUT.
      if (!(error instanceof InfraError)) throw error;
      if (attempt < deps.partRetries) {
        await deps.sleep(deps.retryBaseMs * 2 ** attempt);
      }
    }
  }
  throw lastError;
}

/** Sube un medio ya descargado. Lanza error si falla; en multipart aborta el uploadId antes de lanzar. */
export async function uploadMedia(
  deps: UploadDeps,
  input: { bytes: Uint8Array; sha256: string; mimeType: string },
): Promise<UploadResult> {
  const plan: MediaUploadPlan = await deps.core.planMedia({
    sha256: input.sha256,
    mimeType: input.mimeType,
    fileSize: input.bytes.length,
  });
  if (plan.alreadyStored) return { objectKey: plan.objectKey, uploaded: false };
  if (plan.mode === null) throw new Error("el núcleo no indicó modo de subida");

  const parts = [...plan.parts].sort((a, b) => a.partNumber - b.partNumber);
  if (parts.length === 0) throw new Error("plan de subida sin partes");

  // Modo local: una sola escritura al endpoint de la app (sin ETag real: se usa el sha256 como etiqueta).
  // Igual que direct, siempre se cierra con media/complete; si no, el registro queda en 'uploading'.
  if (plan.mode === "local") {
    if (parts.length !== 1) throw new Error("el modo local admite una sola URL");
    const etag = (await putWithRetry(deps, parts[0]!.url, input.bytes, input.mimeType)) ?? `"${input.sha256}"`;
    await deps.core.completeMedia({
      objectKey: plan.objectKey,
      uploadId: null,
      parts: [{ partNumber: 1, etag }],
    });
    return { objectKey: plan.objectKey, uploaded: true };
  }

  // Modo direct: una o varias partes. Siempre se cierra con media/complete (uploadId puede ser null).
  const completed: Array<{ partNumber: number; etag: string }> = [];
  const partSize = plan.partSize ?? Math.ceil(input.bytes.length / parts.length);
  try {
    for (const part of parts) {
      const start = (part.partNumber - 1) * partSize;
      const chunk = input.bytes.subarray(start, Math.min(start + partSize, input.bytes.length));
      const etag = await putWithRetry(deps, part.url, chunk, input.mimeType);
      if (etag === null) throw new Error(`la parte ${part.partNumber} no devolvió ETag`);
      completed.push({ partNumber: part.partNumber, etag });
    }
  } catch (error) {
    if (plan.uploadId !== null) {
      await deps.core.abortMedia({ objectKey: plan.objectKey, uploadId: plan.uploadId }).catch(() => undefined);
    }
    throw error;
  }

  await deps.core.completeMedia({ objectKey: plan.objectKey, uploadId: plan.uploadId, parts: completed });
  return { objectKey: plan.objectKey, uploaded: true };
}
