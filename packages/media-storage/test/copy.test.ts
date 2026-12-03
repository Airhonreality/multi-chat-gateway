import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FsMediaStorage, copyMediaObjects, type CopyItem, type MediaBytesWriter } from "../src/index";
import { randomBytesOf, randomObjectKey } from "./helpers/contract";

const SECRET = "copy-test-secret-0123456789abcdef-xyz";

describe("copyMediaObjects", () => {
  let srcDir: string;
  let dstDir: string;
  let source: FsMediaStorage;
  let target: FsMediaStorage;

  beforeEach(async () => {
    srcDir = await mkdtemp(join(tmpdir(), "media-src-"));
    dstDir = await mkdtemp(join(tmpdir(), "media-dst-"));
    source = new FsMediaStorage({ rootDir: srcDir, publicBaseUrl: "http://localhost:3000", hmacSecret: SECRET });
    target = new FsMediaStorage({ rootDir: dstDir, publicBaseUrl: "http://localhost:3000", hmacSecret: SECRET });
  });

  afterEach(async () => {
    await rm(srcDir, { recursive: true, force: true });
    await rm(dstDir, { recursive: true, force: true });
  });

  async function seed(count: number): Promise<CopyItem[]> {
    const items: CopyItem[] = [];
    for (let i = 0; i < count; i++) {
      const objectKey = randomObjectKey();
      await source.putBytes(objectKey, randomBytesOf(100 + i), { mimeType: "image/png" });
      items.push({ objectKey, mimeType: "image/png" });
    }
    return items;
  }

  it("copia todo a un destino vacío y los bytes coinciden", async () => {
    const items = await seed(5);
    const result = await copyMediaObjects(source, target, items, { concurrency: 2 });

    expect(result).toEqual({ copied: 5, skipped: 0, failed: 0, failedKeys: [] });
    for (const item of items) {
      await expect(target.exists(item.objectKey)).resolves.toBe(true);
      expect(Buffer.from(await target.getBytes(item.objectKey))).toEqual(Buffer.from(await source.getBytes(item.objectKey)));
    }
  });

  it("es idempotente: una segunda pasada solo salta", async () => {
    const items = await seed(3);
    await copyMediaObjects(source, target, items);
    const second = await copyMediaObjects(source, target, items);

    expect(second).toEqual({ copied: 0, skipped: 3, failed: 0, failedKeys: [] });
  });

  it("cuenta los fallos definitivos sin lanzar y los reporta", async () => {
    const items = await seed(2);
    const missing: CopyItem = { objectKey: randomObjectKey(), mimeType: "image/png" };
    const onError = vi.fn();

    const result = await copyMediaObjects(source, target, [...items, missing], { retries: 1, retryDelayMs: 0, onError });

    expect(result.copied).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.failedKeys).toEqual([missing.objectKey]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toEqual(missing);
  });

  it("reintenta una escritura que falla temporalmente", async () => {
    const items = await seed(1);
    let attempts = 0;
    const flaky: MediaBytesWriter = {
      exists: (key) => target.exists(key),
      putBytes: async (key, bytes, meta) => {
        attempts++;
        if (attempts === 1) throw new Error("fallo transitorio");
        return target.putBytes(key, bytes, meta);
      },
    };

    const result = await copyMediaObjects(source, flaky, items, { retries: 2, retryDelayMs: 0 });

    expect(attempts).toBe(2);
    expect(result).toEqual({ copied: 1, skipped: 0, failed: 0, failedKeys: [] });
  });

  it("valida concurrencia y reintentos", async () => {
    await expect(copyMediaObjects(source, target, [], { concurrency: 0 })).rejects.toThrow(RangeError);
    await expect(copyMediaObjects(source, target, [], { retries: -1 })).rejects.toThrow(RangeError);
  });

  it("lista vacía devuelve contadores a cero", async () => {
    await expect(copyMediaObjects(source, target, [])).resolves.toEqual({ copied: 0, skipped: 0, failed: 0, failedKeys: [] });
  });
});
