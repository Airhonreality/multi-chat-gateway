import { describe, expect, it } from "vitest";
import {
  LOCAL_MEDIA_MAX_TTL_SECONDS,
  localMediaCanonical,
  signLocalMedia,
  verifyLocalMedia,
  type VerifyLocalMediaInput,
} from "./local-media-signature";

const SECRET = "secreto-de-prueba-no-real";
const KEY = `media/0b8f3a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b/${"b".repeat(64)}`;
const NOW = 1_800_000_000;

interface InputOverrides {
  expires?: number;
  method?: "GET" | "PUT";
  objectKey?: string;
  secret?: string;
  signature?: string | null;
}

function input(overrides: InputOverrides = {}): VerifyLocalMediaInput {
  const expires = overrides.expires ?? NOW + 300;
  const method = overrides.method ?? "GET";
  const objectKey = overrides.objectKey ?? KEY;
  return {
    secret: overrides.secret ?? SECRET,
    method,
    objectKey,
    expires: String(expires),
    signature: overrides.signature === undefined ? signLocalMedia(SECRET, method, objectKey, expires) : overrides.signature,
    nowSeconds: NOW,
  };
}

describe("verifyLocalMedia", () => {
  it("acepta una firma correcta dentro de plazo", () => {
    expect(verifyLocalMedia(input())).toEqual({ ok: true });
  });

  it("rechaza una firma de otro método (GET firmado usado como PUT)", () => {
    const signedForGet = input();
    expect(verifyLocalMedia({ ...signedForGet, method: "PUT" })).toEqual({ ok: false, code: "BAD_SIGNATURE" });
  });

  it("rechaza si cambia la clave del medio", () => {
    const other = `media/0b8f3a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b/${"c".repeat(64)}`;
    expect(verifyLocalMedia(input({ objectKey: other, signature: signLocalMedia(SECRET, "GET", KEY, NOW + 300) }))).toEqual({
      ok: false,
      code: "BAD_SIGNATURE",
    });
  });

  it("rechaza con otro secreto", () => {
    expect(verifyLocalMedia(input({ secret: "otro-secreto" }))).toEqual({ ok: false, code: "BAD_SIGNATURE" });
  });

  it("rechaza URLs caducadas", () => {
    expect(verifyLocalMedia(input({ expires: NOW - 1 }))).toEqual({ ok: false, code: "EXPIRED" });
  });

  it("rechaza vidas demasiado largas", () => {
    expect(verifyLocalMedia(input({ expires: NOW + LOCAL_MEDIA_MAX_TTL_SECONDS + 1 }))).toEqual({
      ok: false,
      code: "TOO_LONG",
    });
  });

  it("rechaza parámetros mal formados o ausentes", () => {
    const base = input();
    expect(verifyLocalMedia({ ...base, expires: null })).toEqual({ ok: false, code: "MALFORMED" });
    expect(verifyLocalMedia({ ...base, signature: null })).toEqual({ ok: false, code: "MALFORMED" });
    expect(verifyLocalMedia({ ...base, expires: "abc" })).toEqual({ ok: false, code: "MALFORMED" });
    expect(verifyLocalMedia({ ...base, signature: "zz" })).toEqual({ ok: false, code: "MALFORMED" });
  });
});

describe("localMediaCanonical", () => {
  it("fija el formato de la cadena firmada que debe reproducir el adaptador fs", () => {
    expect(localMediaCanonical("GET", KEY, 42)).toBe(`GET\n${KEY}\n42`);
  });
});
