import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { conectarServidorMcp } from "../src/conexion";

const require = createRequire(import.meta.url);
// Node carga tsx como loader de ESM para ejecutar el fixture TypeScript sin paso de compilación.
const TSX_LOADER = pathToFileURL(require.resolve("tsx/esm")).href;
const FIXTURE = fileURLToPath(new URL("./fixtures/servidor-stdio.ts", import.meta.url));

describe("integración stdio con servidor MCP en proceso", () => {
  it("lanza el servidor sin shell, descubre herramientas, llama y cierra", async () => {
    const conexion = await conectarServidorMcp({
      config: {
        transporte: "stdio",
        nombre: "stdio-prueba",
        comando: process.execPath,
        argumentos: ["--import", TSX_LOADER, FIXTURE],
      },
      comandosPermitidos: [process.execPath],
      tiempoConexionMs: 20_000,
    });
    try {
      const herramientas = await conexion.listTools();
      expect(herramientas.map((h) => h.nombre)).toContain("leer_estado");
      expect(herramientas.find((h) => h.nombre === "escribir_dato")?.readOnly).toBe(false);

      const r = await conexion.callTool("leer_estado", {});
      expect(r.origen).toEqual({ servidor: "stdio-prueba", herramienta: "leer_estado" });
      expect(r.contenido).toEqual([{ tipo: "texto", texto: "estado: ok" }]);
    } finally {
      await conexion.close();
    }
    await expect(conexion.listTools()).rejects.toMatchObject({ codigo: "DESCONECTADO" });
  }, 30_000);
});
