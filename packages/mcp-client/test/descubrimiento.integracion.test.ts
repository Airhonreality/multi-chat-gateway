import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { conectarServidorMcp, type ConexionMcp } from "../src/conexion";
import { createMcpDiscovery, type HerramientaDescubiertaMcp } from "../src/descubrimiento";
import { McpClientError } from "../src/errores";
import { arrancarServidorHttp, type ServidorHttpPrueba } from "./fixtures/servidor-http";

const TOKEN = "TOKEN-FICTICIO-DESCUBRIMIENTO-789";

const fuentePara = (url: string, token: string = TOKEN) => ({
  name: "prueba",
  kind: "mcp" as const,
  config: { transporte: "http", url, cabeceras: { Authorization: `Bearer ${token}` } },
});

const porId = (lista: HerramientaDescubiertaMcp[]) => new Map(lista.map((h) => [h.id, h]));

describe("createMcpDiscovery con el servidor MCP de prueba (HTTP local)", () => {
  let servidor: ServidorHttpPrueba;

  beforeAll(async () => {
    servidor = await arrancarServidorHttp(TOKEN);
  });

  afterAll(async () => {
    await servidor?.cerrar();
  });

  it("devuelve herramientas de solo lectura y de escritura con id mcp.<servidor>.<nombre>", async () => {
    const descubridor = createMcpDiscovery();
    const herramientas = porId(await descubridor.descubrir(fuentePara(servidor.url)));

    expect(herramientas.get("mcp.prueba.leer_estado")).toMatchObject({ readOnly: true });
    expect(herramientas.get("mcp.prueba.grande")).toMatchObject({ readOnly: true });
    expect(herramientas.get("mcp.prueba.escribir_dato")).toMatchObject({ readOnly: false });
    expect(herramientas.get("mcp.prueba.escribir_dato")?.inputSchema).toMatchObject({
      type: "object",
      properties: { clave: { type: "string" } },
    });
    expect(herramientas.get("mcp.prueba.escribir_dato")?.motivoRechazo).toBeUndefined();
  });

  it("rechaza con motivo una herramienta con palabra clave fuera del subconjunto, sin esquema utilizable", async () => {
    const herramientas = porId(await createMcpDiscovery().descubrir(fuentePara(servidor.url)));
    const rechazada = herramientas.get("mcp.prueba.patron_no_soportado");

    expect(rechazada?.inputSchema).toBeNull();
    expect(rechazada?.motivoRechazo).toContain("pattern");
    expect(rechazada?.readOnly).toBe(true);
  });

  it("cierra la conexión tras un descubrimiento correcto", async () => {
    const cierre = vi.fn();
    const descubridor = createMcpDiscovery({
      conectar: async (opciones) => {
        const conexion = await conectarServidorMcp(opciones);
        return { ...conexion, close: async () => { cierre(); await conexion.close(); } };
      },
    });
    await descubridor.descubrir(fuentePara(servidor.url));
    expect(cierre).toHaveBeenCalledTimes(1);
  });

  it("cierra la conexión aunque falle el listado, y propaga un error tipado", async () => {
    const cierre = vi.fn();
    const descubridor = createMcpDiscovery({
      conectar: async (opciones) => {
        const conexion = await conectarServidorMcp(opciones);
        return {
          ...conexion,
          listTools: async (): Promise<never> => {
            throw new Error("fallo simulado del listado");
          },
          close: async () => {
            cierre();
            await conexion.close();
          },
        };
      },
    });
    await expect(descubridor.descubrir(fuentePara(servidor.url))).rejects.toThrow("fallo simulado del listado");
    expect(cierre).toHaveBeenCalledTimes(1);
  });

  it("no devuelve ni expone el token de autorización, ni en éxito ni en error", async () => {
    const correcto = await createMcpDiscovery().descubrir(fuentePara(servidor.url));
    expect(JSON.stringify(correcto)).not.toContain(TOKEN);

    const error = await createMcpDiscovery()
      .descubrir(fuentePara(servidor.url, "TOKEN-INCORRECTO-XYZ"))
      .then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(McpClientError);
    expect(JSON.stringify({ message: (error as Error).message, stack: (error as Error).stack, codigo: (error as McpClientError).codigo })).not.toContain(TOKEN);
    expect((error as Error).message).not.toContain("TOKEN-INCORRECTO-XYZ");
  });

  it("rechaza fuentes que no son de tipo mcp sin conectar", async () => {
    const conectar = vi.fn();
    await expect(
      createMcpDiscovery({ conectar }).descubrir({ name: "bd", kind: "base_datos", config: {} }),
    ).rejects.toMatchObject({ codigo: "CONFIG_INVALIDA" });
    expect(conectar).not.toHaveBeenCalled();
  });
});

describe("createMcpDiscovery con servidor inalcanzable", () => {
  it("lanza un error tipado de conexión y no deja nada abierto", async () => {
    // Puerto efímero que se libera antes de conectar: nadie escucha en él.
    const temporal = await arrancarServidorHttp(TOKEN);
    const url = temporal.url;
    await temporal.cerrar();

    const cierre = vi.fn();
    const conectar = vi.fn(async (opciones) => {
      const conexion = await conectarServidorMcp(opciones);
      return { ...conexion, close: async () => { cierre(); await conexion.close(); } };
    });

    const error = await createMcpDiscovery({ conectar, tiempoConexionMs: 5_000 })
      .descubrir(fuentePara(url))
      .then(() => null, (e: unknown) => e);

    expect(error).toBeInstanceOf(McpClientError);
    expect((error as McpClientError).codigo).toBe("CONEXION_FALLIDA");
    expect(JSON.stringify(error)).not.toContain(TOKEN);
    // La conexión nunca llegó a abrirse, así que no hay nada que cerrar.
    expect(cierre).not.toHaveBeenCalled();
  });

  it("no ejecuta comandos stdio fuera de la lista blanca", async () => {
    const error = await createMcpDiscovery({ comandosPermitidos: [] })
      .descubrir({ name: "prueba", kind: "mcp", config: { transporte: "stdio", comando: "/bin/no-permitido", argumentos: [] } })
      .then(() => null, (e: unknown) => e);
    expect((error as McpClientError).codigo).toBe("COMANDO_NO_PERMITIDO");
  });
});

describe("createMcpDiscovery: validación de la fuente", () => {
  it("rechaza un nombre de fuente que no cabe en un id de herramienta", async () => {
    await expect(
      createMcpDiscovery().descubrir({ name: "Mayusculas-No", kind: "mcp", config: { transporte: "http", url: "https://ejemplo.invalido/mcp" } }),
    ).rejects.toMatchObject({ codigo: "CONFIG_INVALIDA" });
  });
});
