import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conectarServidorMcp, type ConexionMcp } from "../src/conexion";
import { McpClientError } from "../src/errores";
import { arrancarServidorHttp, type ServidorHttpPrueba } from "./fixtures/servidor-http";

const TOKEN = "TOKEN-FICTICIO-PRUEBA-123";

describe("integración HTTP con servidor MCP en proceso", () => {
  let servidor: ServidorHttpPrueba;
  let conexion: ConexionMcp;

  beforeAll(async () => {
    servidor = await arrancarServidorHttp(TOKEN);
    conexion = await conectarServidorMcp({
      config: { transporte: "http", nombre: "prueba", url: servidor.url, cabeceras: { Authorization: `Bearer ${TOKEN}` } },
    });
  });

  afterAll(async () => {
    await conexion?.close();
    await servidor?.cerrar();
  });

  it("descubre herramientas con su JSON Schema y la bandera de solo lectura", async () => {
    const herramientas = await conexion.listTools();
    const porNombre = new Map(herramientas.map((h) => [h.nombre, h]));
    expect(porNombre.get("leer_estado")?.readOnly).toBe(true);
    expect(porNombre.get("escribir_dato")?.readOnly).toBe(false);
    expect(porNombre.get("grande")?.readOnly).toBe(true);
    expect(porNombre.get("escribir_dato")?.inputSchema).toMatchObject({ type: "object", properties: { clave: { type: "string" } } });
  });

  it("ejecuta una herramienta de solo lectura y devuelve el contenido como dato no confiable", async () => {
    const r = await conexion.callTool("leer_estado", {});
    expect(r).toEqual({
      tipo: "dato_no_confiable",
      origen: { servidor: "prueba", herramienta: "leer_estado" },
      esError: false,
      truncado: false,
      contenido: [{ tipo: "texto", texto: "estado: ok" }],
    });
  });

  it("ejecuta una herramienta de escritura con argumentos válidos", async () => {
    const r = await conexion.callTool("escribir_dato", { clave: "abc" });
    expect(r.contenido).toEqual([{ tipo: "texto", texto: "escrito:abc" }]);
  });

  it("corta una llamada que supera el tiempo máximo con TIEMPO_AGOTADO", async () => {
    const inicio = Date.now();
    await expect(conexion.callTool("lento", {}, { tiempoMaxMs: 300 })).rejects.toMatchObject({ codigo: "TIEMPO_AGOTADO" });
    expect(Date.now() - inicio).toBeLessThan(1_500);
  });

  it("trunca un resultado grande y lo marca", async () => {
    const r = await conexion.callTool("grande", { caracteres: 200_000 }, { limiteBytes: 4_096 });
    expect(r.truncado).toBe(true);
    const texto = r.contenido.map((b) => (b.tipo === "texto" ? b.texto : "")).join("");
    expect(texto).toContain("TRUNCADO");
    expect(new TextEncoder().encode(texto).byteLength).toBeLessThan(4_096 + 200);
  });

  it("un argumento inválido llega como error de herramienta (esError) envuelto como dato", async () => {
    // El SDK de servidor valida con Zod y responde isError: true, no un error de protocolo.
    const r = await conexion.callTool("eco_numero", { cantidad: "no es número" });
    expect(r.esError).toBe(true);
    expect(r.tipo).toBe("dato_no_confiable");
  });

  it("un fallo de la herramienta se devuelve como esError sin copiar cabeceras", async () => {
    const r = await conexion.callTool("fallar", {});
    expect(r.esError).toBe(true);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it("tras cerrar, las llamadas fallan con DESCONECTADO", async () => {
    const temporal = await conectarServidorMcp({
      config: { transporte: "http", url: servidor.url, cabeceras: { Authorization: `Bearer ${TOKEN}` } },
    });
    await temporal.close();
    await temporal.close(); // idempotente
    await expect(temporal.listTools()).rejects.toMatchObject({ codigo: "DESCONECTADO" });
  });
});

describe("integración HTTP: fallos de autenticación", () => {
  let servidor: ServidorHttpPrueba;

  beforeAll(async () => {
    servidor = await arrancarServidorHttp(TOKEN);
  });

  afterAll(async () => {
    await servidor?.cerrar();
  });

  it("una cabecera incorrecta falla con CONEXION_FALLIDA y sin el valor del secreto en el mensaje", async () => {
    const intento = conectarServidorMcp({
      config: { transporte: "http", url: servidor.url, cabeceras: { Authorization: "Bearer INCORRECTO-SECRETO-XYZ" } },
      tiempoConexionMs: 5_000,
    });
    const error = await intento.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(McpClientError);
    expect((error as McpClientError).codigo).toBe("CONEXION_FALLIDA");
    expect((error as Error).message).not.toContain("INCORRECTO-SECRETO-XYZ");
    expect((error as Error).message).not.toContain("Bearer");
  });
});
