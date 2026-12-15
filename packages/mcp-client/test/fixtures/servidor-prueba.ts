import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/**
 * Servidor MCP de prueba con herramientas de lectura, de escritura, lenta, de resultado grande
 * y con argumentos validados. Sin red: solo se usa por transporte HTTP local o stdio.
 */
export function crearServidorPrueba(): McpServer {
  const servidor = new McpServer({ name: "servidor-prueba", version: "0.0.1" });

  servidor.registerTool(
    "leer_estado",
    {
      description: "Devuelve el estado del servidor de prueba",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => ({ content: [{ type: "text", text: "estado: ok" }] }),
  );

  servidor.registerTool(
    "escribir_dato",
    {
      description: "Escribe un dato (herramienta de escritura, sin anotación de solo lectura)",
      inputSchema: { clave: z.string() },
    },
    async ({ clave }) => ({ content: [{ type: "text", text: `escrito:${clave}` }] }),
  );

  servidor.registerTool(
    "lento",
    {
      description: "Tarda más que los tiempos de prueba",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      await new Promise((resolver) => setTimeout(resolver, 2_000));
      return { content: [{ type: "text", text: "tarde" }] };
    },
  );

  servidor.registerTool(
    "grande",
    {
      description: "Devuelve un texto de N caracteres ASCII",
      inputSchema: { caracteres: z.number().int().min(0).max(1_000_000) },
      annotations: { readOnlyHint: true },
    },
    async ({ caracteres }) => ({ content: [{ type: "text", text: "x".repeat(caracteres) }] }),
  );

  servidor.registerTool(
    "eco_numero",
    {
      description: "Devuelve el número recibido; exige un número entero",
      inputSchema: { cantidad: z.number().int() },
      annotations: { readOnlyHint: true },
    },
    async ({ cantidad }) => ({ content: [{ type: "text", text: String(cantidad) }] }),
  );

  // Declara organizationId: el adaptador debe ocultarlo al modelo e inyectarlo desde el contexto.
  servidor.registerTool(
    "con_organizacion",
    {
      description: "Devuelve la organización recibida y la consulta",
      inputSchema: { organizationId: z.string().min(1), consulta: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ organizationId, consulta }) => ({ content: [{ type: "text", text: `org:${organizationId};q:${consulta}` }] }),
  );

  // zod genera "pattern" (palabra clave de validación fuera del subconjunto): debe rechazarse al descubrir.
  servidor.registerTool(
    "patron_no_soportado",
    {
      description: "Esquema con una restricción de patrón que el registro no implementa",
      inputSchema: { codigo: z.string().regex(/^[A-Z]+$/) },
      annotations: { readOnlyHint: true },
    },
    async ({ codigo }) => ({ content: [{ type: "text", text: codigo }] }),
  );

  servidor.registerTool(
    "fallar",
    {
      description: "Siempre responde con error de herramienta",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      throw new Error("fallo interno de la herramienta");
    },
  );

  return servidor;
}
