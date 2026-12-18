import { describe, expect, it } from "vitest";
import { resolveSyncMarker } from "../src/sync-marker";

describe("resolveSyncMarker (marca de sincronización al reconectar)", () => {
  it("con almacén de historial vacío borra la marca para pedir la sincronización completa", () => {
    expect(resolveSyncMarker(3, true)).toBe(0);
    expect(resolveSyncMarker(1, true)).toBe(0);
  });

  it("con almacén de historial con datos conserva la marca y la reconexión se salta la espera", () => {
    expect(resolveSyncMarker(3, false)).toBe(3);
    expect(resolveSyncMarker(0, false)).toBe(0);
  });

  it("con almacén vacío y marca ya en cero no cambia nada", () => {
    expect(resolveSyncMarker(0, true)).toBe(0);
  });
});
