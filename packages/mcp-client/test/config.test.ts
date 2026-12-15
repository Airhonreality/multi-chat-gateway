import { describe, expect, it } from "vitest";
import { parseConfigServidorMcp } from "../src/config";
import { McpClientError } from "../src/errores";
import { conectarServidorMcp } from "../src/conexion";

/** Valor de secreto ficticio: ninguna excepción debe contenerlo. */
const SECRETO = "SECRETO-FICTICIO-98765";

function codigoDe(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof McpClientError ? error.codigo : "OTRO";
  }
  return undefined;
}

describe("validación de configuración HTTP", () => {
  it("acepta https y http hacia localhost", () => {
    expect(parseConfigServidorMcp({ transporte: "http", url: "https://ejemplo.invalido/mcp" }).transporte).toBe("http");
    expect(parseConfigServidorMcp({ transporte: "http", url: "http://localhost:3000/mcp" }).transporte).toBe("http");
    expect(parseConfigServidorMcp({ transporte: "http", url: "http://127.0.0.1:3000/mcp" }).transporte).toBe("http");
  });

  it("rechaza http hacia hosts remotos", () => {
    expect(codigoDe(() => parseConfigServidorMcp({ transporte: "http", url: "http://ejemplo.invalido/mcp" }))).toBe("CONFIG_INVALIDA");
  });

  it("rechaza URL con credenciales embebidas", () => {
    expect(codigoDe(() => parseConfigServidorMcp({ transporte: "http", url: "https://usuario:clave@ejemplo.invalido/mcp" }))).toBe("CONFIG_INVALIDA");
  });

  it("rechaza nombres de cabecera no válidos y valores con saltos de línea", () => {
    expect(codigoDe(() => parseConfigServidorMcp({ transporte: "http", url: "https://ejemplo.invalido", cabeceras: { "mal nombre": "x" } }))).toBe("CONFIG_INVALIDA");
    expect(codigoDe(() => parseConfigServidorMcp({ transporte: "http", url: "https://ejemplo.invalido", cabeceras: { Authorization: "a\r\nb" } }))).toBe("CONFIG_INVALIDA");
  });

  it("los errores de validación no repiten valores de cabecera", () => {
    try {
      parseConfigServidorMcp({ transporte: "http", url: "ftp://ejemplo.invalido", cabeceras: { Authorization: `Bearer ${SECRETO}` } });
      throw new Error("debía fallar");
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(SECRETO);
    }
  });
});

describe("validación de configuración stdio", () => {
  it("acepta un comando simple con argumentos literales", () => {
    const config = parseConfigServidorMcp({ transporte: "stdio", comando: "/usr/bin/node", argumentos: ["servidor.js"] });
    expect(config.transporte === "stdio" && config.argumentos).toEqual(["servidor.js"]);
  });

  it("rechaza comandos con metacaracteres de shell", () => {
    for (const comando of ["node; rm -rf /", "node && curl x", "$(whoami)", "`id`", "node|cat", "a b", "node > /tmp/x", "node\n"]) {
      expect(codigoDe(() => parseConfigServidorMcp({ transporte: "stdio", comando })), comando).toBe("COMANDO_CON_METACARACTERES");
    }
  });

  it("rechaza nombres de variable de entorno no válidos", () => {
    expect(codigoDe(() => parseConfigServidorMcp({ transporte: "stdio", comando: "node", entorno: { "A-B": "x" } }))).toBe("CONFIG_INVALIDA");
  });
});

describe("seguridad de la conexión stdio", () => {
  it("rechaza un comando fuera de la lista blanca antes de lanzar ningún proceso", async () => {
    await expect(
      conectarServidorMcp({
        config: { transporte: "stdio", comando: "/bin/sh", argumentos: ["-c", "echo no"] },
        comandosPermitidos: ["/usr/bin/node"],
      }),
    ).rejects.toMatchObject({ codigo: "COMANDO_NO_PERMITIDO" });
  });

  it("sin lista blanca no se permite ningún comando stdio", async () => {
    await expect(
      conectarServidorMcp({ config: { transporte: "stdio", comando: process.execPath } }),
    ).rejects.toMatchObject({ codigo: "COMANDO_NO_PERMITIDO" });
  });

  it("un comando con metacaracteres se rechaza aunque esté en la lista blanca", async () => {
    await expect(
      conectarServidorMcp({
        config: { transporte: "stdio", comando: "node;id" },
        comandosPermitidos: ["node;id"],
      }),
    ).rejects.toMatchObject({ codigo: "COMANDO_CON_METACARACTERES" });
  });
});
