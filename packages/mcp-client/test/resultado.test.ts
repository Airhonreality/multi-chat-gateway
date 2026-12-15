import { describe, expect, it } from "vitest";
import { envolverResultado, truncarTexto } from "../src/resultado";

describe("truncado del resultado", () => {
  it("no trunca un texto dentro del límite", () => {
    const r = envolverResultado("s", "h", [{ type: "text", text: "hola" }], false, 100);
    expect(r.truncado).toBe(false);
    expect(r.contenido).toEqual([{ tipo: "texto", texto: "hola" }]);
  });

  it("trunca al superar el límite y añade una marca explícita", () => {
    const r = envolverResultado("s", "h", [{ type: "text", text: "x".repeat(1000) }], false, 100);
    expect(r.truncado).toBe(true);
    const textos = r.contenido.map((b) => (b.tipo === "texto" ? b.texto : ""));
    expect(textos[0]?.length).toBe(100);
    expect(textos[textos.length - 1]).toContain("TRUNCADO");
    expect(textos[textos.length - 1]).toContain("1000");
  });

  it("el límite cuenta bytes UTF-8, no caracteres", () => {
    const t = truncarTexto("ñ".repeat(50), 10); // cada ñ ocupa 2 bytes
    expect(new TextEncoder().encode(t.texto).byteLength).toBeLessThanOrEqual(10);
    expect(t.truncado).toBe(true);
  });

  it("cuenta el total original aunque haya varios bloques de texto", () => {
    const r = envolverResultado(
      "s",
      "h",
      [
        { type: "text", text: "a".repeat(60) },
        { type: "text", text: "b".repeat(60) },
      ],
      false,
      80,
    );
    expect(r.truncado).toBe(true);
    const marca = r.contenido[r.contenido.length - 1];
    expect(marca && marca.tipo === "texto" && marca.texto).toContain("120 bytes");
  });

  it("reduce los bloques no textuales a su tipo MIME", () => {
    const r = envolverResultado("s", "h", [{ type: "image", data: "AAAA", mimeType: "image/png" }], false, 100);
    expect(r.contenido).toEqual([{ tipo: "no_textual", mimeType: "image/png" }]);
    expect(JSON.stringify(r)).not.toContain("AAAA");
  });

  it("marca el contenido como dato no confiable con origen", () => {
    const r = envolverResultado("mi-servidor", "leer", [], true, 100);
    expect(r).toMatchObject({ tipo: "dato_no_confiable", origen: { servidor: "mi-servidor", herramienta: "leer" }, esError: true });
  });
});
