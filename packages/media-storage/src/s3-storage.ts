import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { MediaUploadPlanResult } from "@agency/core";
import { assertObjectKey } from "./object-key";
import type { MediaStorageAdapter } from "./types";

/** Hasta 16 MiB: una sola PUT presignada. Por encima: multipart. */
export const SINGLE_PUT_MAX_BYTES = 16 * 1024 * 1024;
/** Tamaño de parte del multipart (8 MiB; mínimo S3 5 MiB salvo la última). */
export const MULTIPART_PART_SIZE = 8 * 1024 * 1024;
/** Límite de S3/R2 para partes por subida. */
export const MULTIPART_MAX_PARTS = 10_000;
/** Vida de las URLs presignadas de subida (15 min). */
export const UPLOAD_URL_TTL_SECONDS = 15 * 60;
/** Límite de S3 para presigned URLs (7 días). */
const MAX_PRESIGN_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface S3MediaStorageOptions {
  bucket: string;
  /** Cliente ya configurado (tests o inyección). Si no se pasa, se crea a partir de `connection`. */
  client?: S3Client;
  connection?: {
    /** Endpoint S3-compatible (R2, MinIO). Omitir para AWS S3. */
    endpoint?: string;
    /** R2 usa `auto`. AWS S3 requiere la región real. */
    region?: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle?: boolean;
  };
}

/**
 * Adaptador S3 para Cloudflare R2, AWS S3 y MinIO.
 *
 * - `planUpload`: PUT presignado si el archivo cabe en 16 MiB; si no, multipart con partes de 8 MiB
 *   y una URL presignada `UploadPart` por parte (expiran a los 15 min).
 * - `completeUpload` cierra el multipart con las etags; `abortUpload` lo cancela.
 * - `readUrl`: GET presignado con la vida indicada.
 * - Los bytes nunca pasan por la app: el gateway sube directo al bucket.
 *
 * `requestChecksumCalculation: WHEN_REQUIRED` evita los checksums CRC por defecto del SDK,
 * que R2 y MinIO no siempre aceptan en URLs presignadas.
 */
export class S3MediaStorage implements MediaStorageAdapter {
  private readonly bucket: string;
  private readonly client: S3Client;

  constructor(options: S3MediaStorageOptions) {
    this.bucket = options.bucket;
    if (options.client) {
      this.client = options.client;
    } else {
      if (!options.connection) throw new Error("S3MediaStorage necesita `client` o `connection`");
      const c = options.connection;
      this.client = new S3Client({
        ...(c.endpoint ? { endpoint: c.endpoint } : {}),
        region: c.region ?? "auto",
        forcePathStyle: c.forcePathStyle ?? false,
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
        credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey },
      });
    }
  }

  async exists(objectKey: string): Promise<boolean> {
    assertObjectKey(objectKey);
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: objectKey }));
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  async planUpload(objectKey: string, input: { fileSize: number; mimeType: string }): Promise<MediaUploadPlanResult> {
    assertObjectKey(objectKey);
    if (!Number.isSafeInteger(input.fileSize) || input.fileSize <= 0) {
      throw new RangeError("fileSize debe ser un entero positivo");
    }
    if (await this.exists(objectKey)) {
      return { alreadyStored: true, mode: null, uploadId: null, partSize: null, parts: [] };
    }

    const expiresAt = () => new Date(Date.now() + UPLOAD_URL_TTL_SECONDS * 1000).toISOString();

    if (input.fileSize <= SINGLE_PUT_MAX_BYTES) {
      const url = await getSignedUrl(
        this.client,
        new PutObjectCommand({ Bucket: this.bucket, Key: objectKey, ContentType: input.mimeType }),
        { expiresIn: UPLOAD_URL_TTL_SECONDS },
      );
      return {
        alreadyStored: false,
        mode: "direct",
        uploadId: null,
        partSize: null,
        parts: [{ partNumber: 1, url, expiresAt: expiresAt() }],
      };
    }

    const partCount = Math.ceil(input.fileSize / MULTIPART_PART_SIZE);
    if (partCount > MULTIPART_MAX_PARTS) {
      throw new RangeError(`El archivo requiere ${partCount} partes; el máximo es ${MULTIPART_MAX_PARTS}`);
    }

    const created = await this.client.send(
      new CreateMultipartUploadCommand({ Bucket: this.bucket, Key: objectKey, ContentType: input.mimeType }),
    );
    const uploadId = created.UploadId;
    if (!uploadId) throw new Error("S3 no devolvió UploadId para la subida multipart");

    try {
      const parts: MediaUploadPlanResult["parts"] = [];
      for (let partNumber = 1; partNumber <= partCount; partNumber++) {
        const url = await getSignedUrl(
          this.client,
          new UploadPartCommand({ Bucket: this.bucket, Key: objectKey, UploadId: uploadId, PartNumber: partNumber }),
          { expiresIn: UPLOAD_URL_TTL_SECONDS },
        );
        parts.push({ partNumber, url, expiresAt: expiresAt() });
      }
      return { alreadyStored: false, mode: "direct", uploadId, partSize: MULTIPART_PART_SIZE, parts };
    } catch (error) {
      // No dejar un multipart huérfano si la firma falla a mitad.
      await this.abortUpload(objectKey, uploadId).catch(() => undefined);
      throw error;
    }
  }

  /** Cierra el multipart con las etags ordenadas. Sin `uploadId` (subida de una parte) no hace nada. */
  async completeUpload(objectKey: string, input: { uploadId: string | null; parts: Array<{ partNumber: number; etag: string }> }): Promise<void> {
    assertObjectKey(objectKey);
    if (input.uploadId === null) return;
    if (input.parts.length === 0) throw new Error("completeUpload necesita al menos una parte");
    const parts = [...input.parts].sort((a, b) => a.partNumber - b.partNumber).map((p) => ({ PartNumber: p.partNumber, ETag: p.etag }));
    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: objectKey,
        UploadId: input.uploadId,
        MultipartUpload: { Parts: parts },
      }),
    );
  }

  /** Cancela un multipart incompleto para no dejar partes facturables en el bucket. */
  async abortUpload(objectKey: string, uploadId: string): Promise<void> {
    assertObjectKey(objectKey);
    await this.client.send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: objectKey, UploadId: uploadId }));
  }

  async readUrl(objectKey: string, ttlSeconds: number): Promise<string> {
    assertObjectKey(objectKey);
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > MAX_PRESIGN_TTL_SECONDS) {
      throw new RangeError(`ttlSeconds debe estar entre 1 y ${MAX_PRESIGN_TTL_SECONDS}`);
    }
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: objectKey }), { expiresIn: ttlSeconds });
  }

  async delete(objectKey: string): Promise<void> {
    assertObjectKey(objectKey);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: objectKey }));
  }

  async getBytes(objectKey: string): Promise<Uint8Array> {
    assertObjectKey(objectKey);
    const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: objectKey }));
    if (!out.Body) throw new Error("GetObject devolvió un cuerpo vacío");
    return out.Body.transformToByteArray();
  }

  async putBytes(objectKey: string, bytes: Uint8Array, meta: { mimeType: string }): Promise<void> {
    assertObjectKey(objectKey);
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: objectKey, Body: bytes, ContentType: meta.mimeType }),
    );
  }
}

/** HeadObject devuelve `NotFound` (404); GetObject/DeleteObject pueden devolver `NoSuchKey`. */
function isNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.name === "NotFound" || e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404;
}
