import { mkdtemp, readdir, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FsMediaStorage, verifyLocalReadSignature, verifyLocalRequest, LOCAL_MEDIA_PATH } from "../src/index";
import { randomBytesOf, randomObjectKey } from "./helpers/contract";

const BASE = "http://localhost:3000";
const SECRET = "fs-test-secret-0123456789abcdef0123";

describe("FsMediaStorage (específico)", () => {
  let dir: string;
  let nowMs: number;
  let storage: FsMediaStorage;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "media-fs-"));
    nowMs = Date.parse("2026-01-01T00:00:00Z");
    storage = new FsMediaStorage({ rootDir: dir, publicBaseUrl: `${BASE}/`, hmacSecret: SECRET, now: () => nowMs });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("guarda el objeto en <rootDir>/<clave> y no deja temporales", async () => {
    const key = randomObjectKey();
    const bytes = randomBytesOf(300);
    await storage.writeLocal(key, bytes);

    const onDisk = await readFile(join(dir, key));
    expect(Buffer.from(onDisk)).toEqual(Buffer.from(bytes));

    const orgDir = join(dir, "media", key.split("/")[1] ?? "");
    const entries = await readdir(orgDir);
    expect(entries).toEqual([key.split("/")[2]]);
  });

  it("readLocal devuelve null si no existe", async () => {
    await expect(storage.readLocal(randomObjectKey())).resolves.toBeNull();
  });

  it("planUpload devuelve la URL de subida local sin barra final duplicada", async () => {
    const key = randomObjectKey();
    const plan = await storage.planUpload(key, { fileSize: 10, mimeType: "image/png" });

    expect(plan.mode).toBe("local");
    const url = new URL(plan.parts[0]!.url);
    expect(`${url.origin}${url.pathname}`).toBe(`${BASE}${LOCAL_MEDIA_PATH}/${key}`);
    expect(plan.parts[0]?.expiresAt).toBe(new Date(nowMs + 15 * 60 * 1000).toISOString());
    // La subida va firmada (PUT): sin firma válida el endpoint debe rechazarla.
    const exp = Number(url.searchParams.get("exp"));
    expect(
      verifyLocalRequest({ secret: SECRET, method: "PUT", objectKey: key, exp, sig: url.searchParams.get("sig") ?? "", nowSeconds: Math.floor(nowMs / 1000) }),
    ).toBe(true);
    expect(
      verifyLocalRequest({ secret: SECRET, method: "GET", objectKey: key, exp, sig: url.searchParams.get("sig") ?? "", nowSeconds: Math.floor(nowMs / 1000) }),
    ).toBe(false);
  });

  it("readUrl devuelve URL firmada con expiración verificable", async () => {
    const key = randomObjectKey();
    const url = new URL(await storage.readUrl(key, 300));

    expect(url.origin + url.pathname).toBe(`${BASE}${LOCAL_MEDIA_PATH}/${key}`);
    const exp = Number(url.searchParams.get("exp"));
    const sig = url.searchParams.get("sig") ?? "";
    expect(exp).toBe(Math.floor(nowMs / 1000) + 300);
    expect(verifyLocalReadSignature(SECRET, key, exp, sig, Math.floor(nowMs / 1000))).toBe(true);
  });

  it("la firma no vale para otra clave, otro secreto ni tras expirar", async () => {
    const key = randomObjectKey();
    const url = new URL(await storage.readUrl(key, 60));
    const exp = Number(url.searchParams.get("exp"));
    const sig = url.searchParams.get("sig") ?? "";
    const now = Math.floor(nowMs / 1000);

    expect(verifyLocalReadSignature(SECRET, randomObjectKey(), exp, sig, now)).toBe(false);
    expect(verifyLocalReadSignature("otro-secreto-distinto-0123456789abcdef", key, exp, sig, now)).toBe(false);
    expect(verifyLocalReadSignature(SECRET, key, exp, sig, exp + 1)).toBe(false);
    expect(verifyLocalReadSignature(SECRET, key, exp, "00".repeat(32), now)).toBe(false);
  });

  it("readUrl rechaza ttl no entero o no positivo", async () => {
    await expect(storage.readUrl(randomObjectKey(), -1)).rejects.toThrow(RangeError);
    await expect(storage.readUrl(randomObjectKey(), 1.5)).rejects.toThrow(RangeError);
  });

  it("completeUpload es no-op y no escribe nada", async () => {
    const key = randomObjectKey();
    await storage.completeUpload(key, { uploadId: null, parts: [{ partNumber: 1, etag: '"x"' }] });
    await expect(storage.exists(key)).resolves.toBe(false);
  });

  it("delete ignora objetos inexistentes y borra los existentes", async () => {
    const key = randomObjectKey();
    await storage.writeLocal(key, randomBytesOf(3));
    await storage.delete(key);
    await expect(storage.exists(key)).resolves.toBe(false);
    await expect(storage.delete(key)).resolves.toBeUndefined();
  });
});
