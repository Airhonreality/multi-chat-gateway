import { describe, expect, it } from "vitest";
import { completeMediaUpload, planMediaUpload, type MediaStoragePort, type MediaUploadPlanResult } from "../src";
import { ORG, OTHER_ORG } from "./fakes";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

/** Doble de MediaStoragePort: registra llamadas y mantiene el conjunto de objetos guardados. */
class FakeMediaStorage implements MediaStoragePort {
  objects = new Set<string>();
  planCalls: Array<{ objectKey: string; fileSize: number; mimeType: string }> = [];
  completeCalls: Array<{ objectKey: string; uploadId: string | null; parts: Array<{ partNumber: number; etag: string }> }> = [];
  /** Si true, completeUpload no deja el objeto guardado (simula subida incompleta). */
  dropOnComplete = false;

  async exists(objectKey: string): Promise<boolean> {
    return this.objects.has(objectKey);
  }
  async planUpload(objectKey: string, input: { fileSize: number; mimeType: string }): Promise<MediaUploadPlanResult> {
    this.planCalls.push({ objectKey, ...input });
    return {
      alreadyStored: false,
      mode: "direct",
      uploadId: "upload-1",
      partSize: 8 * 1024 * 1024,
      parts: [{ partNumber: 1, url: "https://storage.test/part-1", expiresAt: "2030-01-01T00:00:00Z" }],
    };
  }
  async completeUpload(
    objectKey: string,
    input: { uploadId: string | null; parts: Array<{ partNumber: number; etag: string }> },
  ): Promise<void> {
    this.completeCalls.push({ objectKey, ...input });
    if (!this.dropOnComplete) this.objects.add(objectKey);
  }
  abortCalls: Array<{ objectKey: string; uploadId: string | null }> = [];
  async abortUpload(objectKey: string, uploadId: string | null): Promise<void> {
    this.abortCalls.push({ objectKey, uploadId });
  }
  async readUrl(objectKey: string): Promise<string> {
    return `https://storage.test/${objectKey}`;
  }
  async delete(objectKey: string): Promise<void> {
    this.objects.delete(objectKey);
  }
}

const request = (sha256: string, fileSize = 2048) => ({ sha256, mimeType: "image/jpeg", fileSize });

describe("planMediaUpload", () => {
  it("un archivo nuevo planifica la subida con la clave media/<org>/<sha256>", async () => {
    const media = new FakeMediaStorage();
    const res = await planMediaUpload({ organizationId: ORG, request: request(SHA_A) }, { media });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.objectKey).toBe(`media/${ORG}/${SHA_A}`);
    expect(res.value.alreadyStored).toBe(false);
    expect(res.value.mode).toBe("direct");
    expect(res.value.uploadId).toBe("upload-1");
    expect(media.planCalls).toEqual([{ objectKey: `media/${ORG}/${SHA_A}`, fileSize: 2048, mimeType: "image/jpeg" }]);
  });

  it("deduplica por sha256: si el objeto ya existe no se planifica ninguna subida", async () => {
    const media = new FakeMediaStorage();
    media.objects.add(`media/${ORG}/${SHA_A}`);
    const res = await planMediaUpload({ organizationId: ORG, request: request(SHA_A) }, { media });

    expect(res.ok && res.value.alreadyStored).toBe(true);
    expect(res.ok && res.value.parts).toEqual([]);
    expect(media.planCalls).toHaveLength(0);
  });

  it("el mismo contenido llegado dos veces se sube una sola vez", async () => {
    const media = new FakeMediaStorage();
    await planMediaUpload({ organizationId: ORG, request: request(SHA_B) }, { media });
    await completeMediaUpload(
      { organizationId: ORG, request: { objectKey: `media/${ORG}/${SHA_B}`, uploadId: "upload-1", parts: [{ partNumber: 1, etag: "e1" }] } },
      { media },
    );
    const second = await planMediaUpload({ organizationId: ORG, request: request(SHA_B) }, { media });

    expect(second.ok && second.value.alreadyStored).toBe(true);
    expect(media.planCalls).toHaveLength(1);
  });

  it("una petición con sha256 mal formado se rechaza sin tocar el almacenamiento", async () => {
    const media = new FakeMediaStorage();
    const res = await planMediaUpload({ organizationId: ORG, request: { sha256: "xyz", mimeType: "image/jpeg", fileSize: 1 } }, { media });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("INVALID_INPUT");
    expect(media.planCalls).toHaveLength(0);
  });

  it("un tamaño cero o negativo se rechaza", async () => {
    const media = new FakeMediaStorage();
    const res = await planMediaUpload({ organizationId: ORG, request: request(SHA_A, 0) }, { media });
    expect(res.ok).toBe(false);
  });
});

describe("completeMediaUpload", () => {
  it("cierra la subida y confirma que el objeto está guardado", async () => {
    const media = new FakeMediaStorage();
    const key = `media/${ORG}/${SHA_A}`;
    await planMediaUpload({ organizationId: ORG, request: request(SHA_A) }, { media });
    const res = await completeMediaUpload(
      { organizationId: ORG, request: { objectKey: key, uploadId: "upload-1", parts: [{ partNumber: 1, etag: "etag-1" }] } },
      { media },
    );

    expect(res).toEqual({ ok: true, value: { objectKey: key, stored: true } });
    expect(media.completeCalls[0]).toEqual({ objectKey: key, uploadId: "upload-1", parts: [{ partNumber: 1, etag: "etag-1" }] });
  });

  it("si el objeto no existe tras cerrar la subida, devuelve NOT_FOUND", async () => {
    const media = new FakeMediaStorage();
    media.dropOnComplete = true;
    const key = `media/${ORG}/${SHA_A}`;
    const res = await completeMediaUpload(
      { organizationId: ORG, request: { objectKey: key, uploadId: "upload-1", parts: [{ partNumber: 1, etag: "e" }] } },
      { media },
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("NOT_FOUND");
  });

  it("una clave de otra organización se rechaza sin cerrar nada", async () => {
    const media = new FakeMediaStorage();
    const res = await completeMediaUpload(
      {
        organizationId: ORG,
        request: { objectKey: `media/${OTHER_ORG}/${SHA_A}`, uploadId: null, parts: [] },
      },
      { media },
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("SCOPE_MISMATCH");
    expect(media.completeCalls).toHaveLength(0);
  });

  it("una petición sin partes válidas se rechaza", async () => {
    const media = new FakeMediaStorage();
    const res = await completeMediaUpload(
      { organizationId: ORG, request: { objectKey: `media/${ORG}/${SHA_A}`, uploadId: "u", parts: [{ partNumber: 0, etag: "" }] } },
      { media },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("INVALID_INPUT");
  });
});
