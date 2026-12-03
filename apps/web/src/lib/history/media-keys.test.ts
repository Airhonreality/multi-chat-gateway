import { describe, expect, it } from "vitest";
import { mediaKeyBelongsTo, mediaUrlFor, parseMediaKey } from "./media-keys";

const ORG = "0b8f3a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const SHA = "a".repeat(64);
const KEY = `media/${ORG}/${SHA}`;

describe("parseMediaKey", () => {
  it("acepta la forma media/<org>/<sha256> y separa sus partes", () => {
    const parsed = parseMediaKey(["media", ORG, SHA]);
    expect(parsed).toEqual({ ok: true, objectKey: KEY, organizationId: ORG, sha256: SHA });
  });

  it("rechaza recorrido de directorios y segmentos vacíos", () => {
    expect(parseMediaKey(["media", "..", SHA]).ok).toBe(false);
    expect(parseMediaKey(["media", ORG, ".", SHA]).ok).toBe(false);
    expect(parseMediaKey(["media", "", SHA]).ok).toBe(false);
    expect(parseMediaKey([]).ok).toBe(false);
  });

  it("rechaza prefijos distintos de media/, sha256 corto o en mayúsculas y UUID inválido", () => {
    expect(parseMediaKey(["otro", ORG, SHA]).ok).toBe(false);
    expect(parseMediaKey(["media", ORG, "a".repeat(63)]).ok).toBe(false);
    expect(parseMediaKey(["media", ORG, "A".repeat(64)]).ok).toBe(false);
    expect(parseMediaKey(["media", "no-es-uuid", SHA]).ok).toBe(false);
  });

  it("rechaza claves con segmentos extra", () => {
    expect(parseMediaKey(["media", ORG, SHA, "extra"]).ok).toBe(false);
  });
});

describe("mediaUrlFor", () => {
  it("construye la URL de la UI bajo /api/media", () => {
    expect(mediaUrlFor(KEY)).toBe(`/api/media/${KEY}`);
  });
});

describe("mediaKeyBelongsTo", () => {
  it("compara la organización de la clave con la de la sesión, sin distinguir mayúsculas", () => {
    expect(mediaKeyBelongsTo(KEY, ORG)).toBe(true);
    expect(mediaKeyBelongsTo(KEY, ORG.toUpperCase())).toBe(true);
    expect(mediaKeyBelongsTo(KEY, "11111111-1111-4111-8111-111111111111")).toBe(false);
  });
});
