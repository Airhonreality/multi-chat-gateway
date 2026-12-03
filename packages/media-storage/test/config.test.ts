import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FsMediaStorage, MediaConfigError, S3MediaStorage, createMediaStorage } from "../src/index";

const S3_SECRET = "s3-secret-value-DO-NOT-LEAK-123";
const S3_KEY_ID = "s3-key-id-VALUE-456";
const HMAC = "hmac-secret-0123456789abcdef-0123456789";

describe("createMediaStorage", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("sin variables usa fs (cero configuración)", () => {
    expect(createMediaStorage({})).toBeInstanceOf(FsMediaStorage);
  });

  it("con MEDIA_STORAGE=fs no exige ninguna otra variable", () => {
    expect(createMediaStorage({ MEDIA_STORAGE: "fs", MEDIA_DIR: "/tmp/x", MEDIA_HMAC_SECRET: HMAC })).toBeInstanceOf(FsMediaStorage);
  });

  it("sin MEDIA_HMAC_SECRET avisa, sin revelar nada, y crea el adaptador", () => {
    expect(createMediaStorage({})).toBeInstanceOf(FsMediaStorage);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("MEDIA_HMAC_SECRET");
  });

  it("MEDIA_STORAGE=s3 con todas las variables crea el adaptador S3", () => {
    const storage = createMediaStorage({
      MEDIA_STORAGE: "s3",
      MEDIA_S3_ENDPOINT: "https://example-account.r2.cloudflarestorage.com",
      MEDIA_S3_BUCKET: "bucket-prueba",
      MEDIA_S3_ACCESS_KEY_ID: S3_KEY_ID,
      MEDIA_S3_SECRET_ACCESS_KEY: S3_SECRET,
      MEDIA_S3_FORCE_PATH_STYLE: "true",
    });
    expect(storage).toBeInstanceOf(S3MediaStorage);
  });

  it.each([
    ["MEDIA_S3_BUCKET", { MEDIA_STORAGE: "s3", MEDIA_S3_ACCESS_KEY_ID: S3_KEY_ID, MEDIA_S3_SECRET_ACCESS_KEY: S3_SECRET }],
    ["MEDIA_S3_ACCESS_KEY_ID", { MEDIA_STORAGE: "s3", MEDIA_S3_BUCKET: "b", MEDIA_S3_SECRET_ACCESS_KEY: S3_SECRET }],
    ["MEDIA_S3_SECRET_ACCESS_KEY", { MEDIA_STORAGE: "s3", MEDIA_S3_BUCKET: "b", MEDIA_S3_ACCESS_KEY_ID: S3_KEY_ID }],
  ])("falta %s: error que nombra la variable", (variable, env) => {
    const run = () => createMediaStorage(env);
    expect(run).toThrow(MediaConfigError);
    expect(run).toThrow(variable);
  });

  it("una cadena vacía cuenta como variable no definida", () => {
    expect(() => createMediaStorage({ MEDIA_STORAGE: "s3", MEDIA_S3_BUCKET: "   ", MEDIA_S3_ACCESS_KEY_ID: S3_KEY_ID, MEDIA_S3_SECRET_ACCESS_KEY: S3_SECRET })).toThrow("MEDIA_S3_BUCKET");
  });

  it("valores inválidos nombran la variable y no muestran su valor", () => {
    const attempt = (env: Record<string, string>) => {
      try {
        createMediaStorage(env);
        return null;
      } catch (error) {
        return error as MediaConfigError;
      }
    };

    const badStorage = attempt({ MEDIA_STORAGE: "gcs" });
    expect(badStorage).toBeInstanceOf(MediaConfigError);
    expect(badStorage?.variable).toBe("MEDIA_STORAGE");

    const badBool = attempt({ MEDIA_STORAGE: "s3", MEDIA_S3_FORCE_PATH_STYLE: "si" });
    expect(badBool?.variable).toBe("MEDIA_S3_FORCE_PATH_STYLE");

    const shortSecret = attempt({ MEDIA_HMAC_SECRET: "corto" });
    expect(shortSecret?.variable).toBe("MEDIA_HMAC_SECRET");
    expect(shortSecret?.message).not.toContain("corto");

    const badUrl = attempt({ MEDIA_PUBLIC_BASE_URL: "no-es-url" });
    expect(badUrl?.variable).toBe("MEDIA_PUBLIC_BASE_URL");
  });

  it("nunca incluye secretos en los mensajes de error", () => {
    try {
      createMediaStorage({ MEDIA_STORAGE: "s3", MEDIA_S3_ACCESS_KEY_ID: S3_KEY_ID, MEDIA_S3_SECRET_ACCESS_KEY: S3_SECRET });
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(S3_SECRET);
      expect(String((error as Error).message)).not.toContain(S3_KEY_ID);
    }
  });
});
