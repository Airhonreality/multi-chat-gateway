import type { MediaStoragePort } from "@agency/core";

/** Lectura de bytes de un objeto. Usada por la migración local -> nube y por el endpoint local. */
export interface MediaBytesReader {
  /** Devuelve los bytes del objeto. Lanza si no existe. */
  getBytes(objectKey: string): Promise<Uint8Array>;
}

/** Escritura directa de bytes (sin pasar por URL firmada). Usada por la migración y los tests. */
export interface MediaBytesWriter {
  exists(objectKey: string): Promise<boolean>;
  /** Escribe bytes bajo la clave. Idempotente: misma clave + mismo contenido = no-op. */
  putBytes(objectKey: string, bytes: Uint8Array, meta: { mimeType: string }): Promise<void>;
}

/**
 * Adaptador completo: implementa el puerto del núcleo más lectura y escritura directas.
 * `FsMediaStorage` y `S3MediaStorage` cumplen esta interfaz.
 */
export interface MediaStorageAdapter extends MediaStoragePort, MediaBytesReader, MediaBytesWriter {
  /** Borra el objeto si existe. Nunca lanza por "no existe". */
  delete(objectKey: string): Promise<void>;
}
