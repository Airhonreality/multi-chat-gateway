import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveLivePgliteDir } from "./live-pglite-path";

describe("resolveLivePgliteDir (base viva en modo live)", () => {
  it("usa la ruta absoluta de PGLITE_DATA_DIR tal cual (sin espacios)", () => {
    expect(resolveLivePgliteDir({ PGLITE_DATA_DIR: "  /home/u/.local/share/mcg/pglite  " })).toBe("/home/u/.local/share/mcg/pglite");
  });

  it("no abre una base vacía en silencio si falta PGLITE_DATA_DIR", () => {
    expect(() => resolveLivePgliteDir({})).toThrow(/PGLITE_DATA_DIR/);
    expect(() => resolveLivePgliteDir({ PGLITE_DATA_DIR: "   " })).toThrow(/PGLITE_DATA_DIR/);
  });

  it("rechaza una ruta relativa: dependería del directorio desde el que arranca la app", () => {
    expect(() => resolveLivePgliteDir({ PGLITE_DATA_DIR: "./.pglite-data" })).toThrow(/absoluta/);
    expect(() => resolveLivePgliteDir({ PGLITE_DATA_DIR: ".pglite" })).toThrow(/absoluta/);
  });

  it("el mensaje de error nombra la ruta esperada del lanzador sin ser ambiguo", () => {
    const absolute = path.resolve("/x/y");
    expect(() => resolveLivePgliteDir({ PGLITE_DATA_DIR: "rel" })).toThrow(/lanzador/);
    expect(resolveLivePgliteDir({ PGLITE_DATA_DIR: absolute })).toBe(absolute);
  });
});
