import { describe, expect, it } from "vitest";
import { construirPeticionExportacion, nombreDesdeCabecera } from "./export-download";

describe("construirPeticionExportacion", () => {
  it("'todas' no envía ids", () => {
    expect(construirPeticionExportacion("all", ["x"], "json", "America/Bogota")).toEqual({
      scope: "all",
      format: "json",
      timeZone: "America/Bogota",
    });
  });

  it("'seleccionados' envía los ids sin repetir", () => {
    expect(construirPeticionExportacion("selected", ["a", "b", "a"], "txt", "UTC")).toEqual({
      scope: "selected",
      conversationIds: ["a", "b"],
      format: "txt",
      timeZone: "UTC",
    });
  });

  it("'seleccionados' sin ninguno no produce petición", () => {
    expect(construirPeticionExportacion("selected", [], "json", "UTC")).toBeNull();
  });
});

describe("nombreDesdeCabecera", () => {
  it("lee el nombre del archivo de Content-Disposition", () => {
    expect(nombreDesdeCabecera('attachment; filename="exportacion-conversaciones-2026-12-15.json"')).toBe(
      "exportacion-conversaciones-2026-12-15.json",
    );
  });

  it("sin cabecera o sin nombre devuelve null", () => {
    expect(nombreDesdeCabecera(null)).toBeNull();
    expect(nombreDesdeCabecera("attachment")).toBeNull();
  });
});
