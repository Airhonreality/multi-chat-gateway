import { CompleteMultipartUploadCommand, CreateMultipartUploadCommand, HeadObjectCommand, UploadPartCommand } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MULTIPART_MAX_PARTS, MULTIPART_PART_SIZE, S3MediaStorage, SINGLE_PUT_MAX_BYTES } from "../src/index";
import { randomObjectKey } from "./helpers/contract";
import { createFakeS3, FAKE_S3_ENDPOINT, type FakeS3 } from "./helpers/fake-s3";

const MIB = 1024 * 1024;

describe("S3MediaStorage (específico, S3 simulado)", () => {
  let fake: FakeS3;
  let storage: S3MediaStorage;

  beforeEach(() => {
    fake = createFakeS3();
    storage = new S3MediaStorage({ bucket: "unit-bucket", client: fake.client });
  });

  afterEach(() => {
    fake.client.destroy();
  });

  it("umbral de subida: 16 MiB exactos es una sola PUT presignada", async () => {
    const plan = await storage.planUpload(randomObjectKey(), { fileSize: SINGLE_PUT_MAX_BYTES, mimeType: "image/png" });
    expect(plan.mode).toBe("direct");
    expect(plan.parts).toHaveLength(1);
    expect(fake.mock.commandCalls(CreateMultipartUploadCommand)).toHaveLength(0);
  });

  it("las URLs presignadas usan el endpoint configurado y caducan a los 15 min", async () => {
    const plan = await storage.planUpload(randomObjectKey(), { fileSize: 1 * MIB, mimeType: "image/png" });
    const url = new URL(plan.parts[0]?.url ?? "");
    // Estilo virtual-hosted: el bucket va en el host, el endpoint en el dominio.
    expect(url.hostname.endsWith(new URL(FAKE_S3_ENDPOINT).hostname)).toBe(true);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
  });

  it("multipart: crea el upload, parte de 8 MiB y una URL por parte con partNumber y uploadId", async () => {
    const key = randomObjectKey();
    const size = 17 * MIB; // 8 + 8 + 1 MiB -> 3 partes
    const plan = await storage.planUpload(key, { fileSize: size, mimeType: "video/mp4" });

    expect(fake.mock.commandCalls(CreateMultipartUploadCommand)).toHaveLength(1);
    expect(plan.uploadId).toBe("fake-upload-1");
    expect(plan.partSize).toBe(MULTIPART_PART_SIZE);
    expect(plan.parts.map((p) => p.partNumber)).toEqual([1, 2, 3]);
    for (const part of plan.parts) {
      const url = new URL(part.url);
      expect(url.searchParams.get("partNumber")).toBe(String(part.partNumber));
      expect(url.searchParams.get("uploadId")).toBe("fake-upload-1");
      expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
    }
    // Las URLs de UploadPart se firman con el mismo cliente (no se envían aquí).
    expect(fake.mock.commandCalls(UploadPartCommand)).toHaveLength(0);
  });

  it("si la clave ya existe no crea multipart", async () => {
    const key = randomObjectKey();
    fake.objects.set(key, new Uint8Array([1, 2, 3]));
    const plan = await storage.planUpload(key, { fileSize: 40 * MIB, mimeType: "video/mp4" });

    expect(plan.alreadyStored).toBe(true);
    expect(plan.uploadId).toBeNull();
    expect(fake.mock.commandCalls(CreateMultipartUploadCommand)).toHaveLength(0);
  });

  it("rechaza archivos que requerirían más partes que el límite de S3", async () => {
    const tooBig = (MULTIPART_MAX_PARTS + 1) * MULTIPART_PART_SIZE - 1;
    await expect(storage.planUpload(randomObjectKey(), { fileSize: tooBig, mimeType: "video/mp4" })).rejects.toThrow(RangeError);
    expect(fake.mock.commandCalls(CreateMultipartUploadCommand)).toHaveLength(0);
  });

  it("rechaza tamaños no positivos", async () => {
    await expect(storage.planUpload(randomObjectKey(), { fileSize: 0, mimeType: "image/png" })).rejects.toThrow(RangeError);
  });

  it("completeUpload envía las etags ordenadas por partNumber", async () => {
    const key = randomObjectKey();
    const plan = await storage.planUpload(key, { fileSize: 17 * MIB, mimeType: "video/mp4" });
    await storage.completeUpload(key, {
      uploadId: plan.uploadId,
      parts: [
        { partNumber: 3, etag: '"c"' },
        { partNumber: 1, etag: '"a"' },
        { partNumber: 2, etag: '"b"' },
      ],
    });

    const calls = fake.mock.commandCalls(CompleteMultipartUploadCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args[0].input.MultipartUpload?.Parts).toEqual([
      { PartNumber: 1, ETag: '"a"' },
      { PartNumber: 2, ETag: '"b"' },
      { PartNumber: 3, ETag: '"c"' },
    ]);
    await expect(storage.exists(key)).resolves.toBe(true);
  });

  it("completeUpload sin uploadId no envía nada", async () => {
    await storage.completeUpload(randomObjectKey(), { uploadId: null, parts: [] });
    expect(fake.mock.calls()).toHaveLength(0);
  });

  it("abortUpload cancela el multipart", async () => {
    const key = randomObjectKey();
    const plan = await storage.planUpload(key, { fileSize: 17 * MIB, mimeType: "video/mp4" });
    await storage.abortUpload(key, plan.uploadId ?? "");
    expect(fake.abortedUploads).toEqual([plan.uploadId]);
  });

  it("exists propaga errores que no son 404", async () => {
    fake.mock.on(HeadObjectCommand).rejects(Object.assign(new Error("Access Denied"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }));
    await expect(storage.exists(randomObjectKey())).rejects.toThrow("Access Denied");
  });

  it("readUrl respeta el ttl y rechaza valores fuera de rango", async () => {
    const url = new URL(await storage.readUrl(randomObjectKey(), 300));
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    await expect(storage.readUrl(randomObjectKey(), 0)).rejects.toThrow(RangeError);
    await expect(storage.readUrl(randomObjectKey(), 7 * 24 * 60 * 60 + 1)).rejects.toThrow(RangeError);
  });
});
