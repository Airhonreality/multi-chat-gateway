import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cargarEntornoLocal, descubrimientoConEntorno } from "../contexto";

describe("cargarEntornoLocal", () => {
  it("lee KEY=valor, ignora comentarios y no sobrescribe lo que ya está en el entorno", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agentes-env-"));
    const archivo = path.join(dir, ".env.local");
    writeFileSync(archivo, ["# comentario", "A=uno", 'B="dos"', "C='tres'", "", "D=", "SIN_IGUAL"].join("\n"));
    const destino: Record<string, string | undefined> = { A: "existente" };
    cargarEntornoLocal(archivo, destino);
    expect(destino).toEqual({ A: "existente", B: "dos", C: "tres", D: "" });
  });

  it("si el archivo no existe no hace nada", () => {
    const destino: Record<string, string | undefined> = {};
    cargarEntornoLocal(path.join(tmpdir(), "no-existe-agentes.env"), destino);
    expect(destino).toEqual({});
  });
});

describe("descubrimientoConEntorno", () => {
  it("resuelve las referencias antes de llamar al adaptador MCP y deja intacta la fuente", async () => {
    const llamadas: Array<Record<string, unknown>> = [];
    const base = {
      descubrir: async (fuente: { kind: string; config: Record<string, unknown>; name: string }) => {
        llamadas.push(fuente.config);
        return [];
      },
    };
    const config = { transporte: "http", url: "https://x.example.test/mcp", cabeceras: [{ cabecera: "Authorization", desdeEntorno: "T" }] };
    await descubrimientoConEntorno(base, { T: "Bearer VALOR-PRUEBA" }).descubrir({ name: "x", kind: "mcp", config });
    expect(llamadas[0]).toEqual({ transporte: "http", url: "https://x.example.test/mcp", cabeceras: { Authorization: "Bearer VALOR-PRUEBA" } });
    expect(config.cabeceras).toEqual([{ cabecera: "Authorization", desdeEntorno: "T" }]);
  });

  it("deja pasar las fuentes que no son MCP sin tocarlas", async () => {
    const recibidas: unknown[] = [];
    const base = { descubrir: async (f: unknown) => (recibidas.push(f), []) };
    await descubrimientoConEntorno(base, {}).descubrir({ name: "bd", kind: "base_datos", config: { x: 1 } });
    expect(recibidas).toEqual([{ name: "bd", kind: "base_datos", config: { x: 1 } }]);
  });
});
