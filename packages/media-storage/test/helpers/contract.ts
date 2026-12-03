import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MediaStorageAdapter } from "../../src/index";

/** Tamaños de referencia (bytes). */
const MIB = 1024 * 1024;

/**
 * Un sujeto de prueba: un adaptador listo para usar y la forma esperada de sus planes de subida.
 * `cleanup` libera recursos (directorios temporales, etc.).
 */
export interface ContractSubject {
  label: string;
  adapter: MediaStorageAdapter;
  /** Modo esperado para subidas de una parte: `local` en fs, `direct` en S3. */
  expectedMode: "local" | "direct";
  /** true si el adaptador implementa multipart real (S3/R2/MinIO). */
  supportsMultipart: boolean;
  /** Cancela un multipart (solo S3). */
  abortUpload?: (objectKey: string, uploadId: string) => Promise<void>;
  cleanup: () => Promise<void>;
}

/** Clave válida aleatoria, con el formato `media/<orgId>/<sha256>`. */
export function randomObjectKey(): string {
  return `media/${randomUUID()}/${randomBytes(32).toString("hex")}`;
}

/** Bytes aleatorios de tamaño pequeño. */
export function randomBytesOf(size: number): Uint8Array {
  return new Uint8Array(randomBytes(size));
}

/** Claves que nunca deben llegar a E/S: traversal, formato roto, vacía. */
export const INVALID_KEYS = [
  "",
  "media/../../etc/passwd",
  `media/${randomUUID()}/../../../secret`,
  `media/${randomUUID()}/${"a".repeat(64)}/extra`,
  `media/not-a-uuid/${"a".repeat(64)}`,
  `media/${randomUUID()}/${"g".repeat(64)}`,
  `/media/${randomUUID()}/${"a".repeat(64)}`,
];

/**
 * Suite de contrato compartida por todos los adaptadores de `MediaStorageAdapter`.
 * Se invoca con `describe.each` desde los tests de cada adaptador.
 */
export function contractTests(create: () => Promise<ContractSubject>): void {
  let subject: ContractSubject;

  // Cada test trabaja con un sujeto limpio.
  beforeEach(async () => {
    subject = await create();
  });
  afterEach(async () => {
    await subject.cleanup();
  });

  const adapter = () => subject.adapter;

  describe("exists", () => {
    it("devuelve false para una clave que no existe", async () => {
      await expect(adapter().exists(randomObjectKey())).resolves.toBe(false);
    });

    it("devuelve true tras escribir la clave", async () => {
      const key = randomObjectKey();
      await adapter().putBytes(key, randomBytesOf(10), { mimeType: "image/png" });
      await expect(adapter().exists(key)).resolves.toBe(true);
    });
  });

  describe("planUpload", () => {
    it("una sola parte para archivos pequeños", async () => {
      const key = randomObjectKey();
      const plan = await adapter().planUpload(key, { fileSize: 1 * MIB, mimeType: "image/jpeg" });

      expect(plan.alreadyStored).toBe(false);
      expect(plan.mode).toBe(subject.expectedMode);
      expect(plan.uploadId).toBeNull();
      expect(plan.partSize).toBeNull();
      expect(plan.parts).toHaveLength(1);
      expect(plan.parts[0]?.partNumber).toBe(1);
      expect(typeof plan.parts[0]?.url).toBe("string");
      expect(Number.isNaN(Date.parse(plan.parts[0]?.expiresAt ?? ""))).toBe(false);
      expect(Date.parse(plan.parts[0]?.expiresAt ?? "")).toBeGreaterThan(Date.now());
    });

    it("archivos grandes: multipart en S3 (partes de 8 MiB); una sola parte local en fs", async () => {
      const key = randomObjectKey();
      const size = 20 * MIB;
      const plan = await adapter().planUpload(key, { fileSize: size, mimeType: "video/mp4" });

      expect(plan.alreadyStored).toBe(false);
      if (subject.supportsMultipart) {
        expect(plan.mode).toBe("direct");
        expect(plan.uploadId).toEqual(expect.any(String));
        expect(plan.partSize).toBe(8 * MIB);
        expect(plan.parts.map((p) => p.partNumber)).toEqual([1, 2, 3]);
        expect(new Set(plan.parts.map((p) => p.url)).size).toBe(3);
        await subject.abortUpload?.(key, plan.uploadId ?? "");
      } else {
        expect(plan.mode).toBe("local");
        expect(plan.uploadId).toBeNull();
        expect(plan.parts).toHaveLength(1);
      }
    });

    it("devuelve alreadyStored sin URLs si la clave ya existe", async () => {
      const key = randomObjectKey();
      await adapter().putBytes(key, randomBytesOf(5), { mimeType: "image/png" });
      const plan = await adapter().planUpload(key, { fileSize: 5, mimeType: "image/png" });

      expect(plan.alreadyStored).toBe(true);
      expect(plan.uploadId).toBeNull();
      expect(plan.parts).toHaveLength(0);
    });
  });

  describe("completeUpload", () => {
    it("es no-op cuando no hay uploadId (subida de una parte o local)", async () => {
      const key = randomObjectKey();
      await expect(adapter().completeUpload(key, { uploadId: null, parts: [] })).resolves.toBeUndefined();
    });
  });

  describe("readUrl", () => {
    it("devuelve una URL que contiene la clave", async () => {
      const key = randomObjectKey();
      const url = await adapter().readUrl(key, 300);

      expect(typeof url).toBe("string");
      expect(decodeURIComponent(new URL(url).pathname)).toContain(key);
    });

    it("rechaza un ttl no válido", async () => {
      await expect(adapter().readUrl(randomObjectKey(), 0)).rejects.toThrow(RangeError);
    });
  });

  describe("getBytes / putBytes", () => {
    it("lo que se escribe se lee igual", async () => {
      const key = randomObjectKey();
      const bytes = randomBytesOf(4096);
      await adapter().putBytes(key, bytes, { mimeType: "application/pdf" });

      expect(Buffer.from(await adapter().getBytes(key))).toEqual(Buffer.from(bytes));
    });

    it("escribir dos veces la misma clave no falla (idempotente)", async () => {
      const key = randomObjectKey();
      const bytes = randomBytesOf(64);
      await adapter().putBytes(key, bytes, { mimeType: "image/png" });
      await expect(adapter().putBytes(key, bytes, { mimeType: "image/png" })).resolves.toBeUndefined();
    });
  });

  describe("delete", () => {
    it("borra el objeto", async () => {
      const key = randomObjectKey();
      await adapter().putBytes(key, randomBytesOf(8), { mimeType: "image/png" });
      await adapter().delete(key);
      await expect(adapter().exists(key)).resolves.toBe(false);
    });

    it("borrar una clave inexistente no falla", async () => {
      await expect(adapter().delete(randomObjectKey())).resolves.toBeUndefined();
    });
  });

  describe("claves inválidas", () => {
    it.each(INVALID_KEYS)("rechaza la clave %j en todas las operaciones", async (badKey) => {
      const a = adapter();
      await expect(a.exists(badKey)).rejects.toThrow();
      await expect(a.planUpload(badKey, { fileSize: 10, mimeType: "image/png" })).rejects.toThrow();
      await expect(a.completeUpload(badKey, { uploadId: null, parts: [] })).rejects.toThrow();
      await expect(a.readUrl(badKey, 60)).rejects.toThrow();
      await expect(a.delete(badKey)).rejects.toThrow();
      await expect(a.getBytes(badKey)).rejects.toThrow();
      await expect(a.putBytes(badKey, randomBytesOf(4), { mimeType: "image/png" })).rejects.toThrow();
    });
  });
}
