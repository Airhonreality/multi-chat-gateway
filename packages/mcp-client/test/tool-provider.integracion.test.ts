import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createToolRegistry, systemTimers, type ToolRegistry } from "@agency/core";
import { conectarServidorMcp, type ConexionMcp } from "../src/conexion";
import {
  crearProveedorHerramientasMcp,
  type ContextoHerramientaMcp,
  type ProveedorHerramientasMcp,
} from "../src/tool-provider";
import type { ResultadoHerramientaMcp } from "../src/resultado";
import { arrancarServidorHttp, type ServidorHttpPrueba } from "./fixtures/servidor-http";

const TOKEN = "TOKEN-FICTICIO-PRUEBA-456";
const ORG_SERVIDOR = "org-del-servidor";
const agente: ContextoHerramientaMcp = { organizationId: ORG_SERVIDOR, agenteDeCliente: true };
const interno: ContextoHerramientaMcp = { organizationId: ORG_SERVIDOR, agenteDeCliente: false };

async function conectar(url: string, nombre: string): Promise<ConexionMcp> {
  return conectarServidorMcp({
    config: { transporte: "http", nombre, url, cabeceras: { Authorization: `Bearer ${TOKEN}` } },
  });
}

describe("adaptador MCP al registro de herramientas (servidor HTTP real)", () => {
  let servidor: ServidorHttpPrueba;
  let conexion: ConexionMcp;
  let proveedor: ProveedorHerramientasMcp;
  let registro: ToolRegistry<ContextoHerramientaMcp, ResultadoHerramientaMcp>;
  let llamadasAlServidor: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    servidor = await arrancarServidorHttp(TOKEN);
    conexion = await conectar(servidor.url, "prueba");
    llamadasAlServidor = vi.spyOn(conexion, "callTool");
    proveedor = await crearProveedorHerramientasMcp({ conexion });
    registro = createToolRegistry([proveedor], { timers: systemTimers });
  });

  afterAll(async () => {
    await conexion?.close();
    await servidor?.cerrar();
  });

  it("lista las herramientas con id mcp.<servidor>.<nombre> y marca solo las de solo lectura", () => {
    const porId = new Map(proveedor.list().map((d) => [d.id, d]));
    expect(porId.get("mcp.prueba.leer_estado")?.readOnly).toBe(true);
    expect(porId.get("mcp.prueba.leer_estado")?.disponibleParaAgentesCliente).toBe(true);
    expect(porId.get("mcp.prueba.escribir_dato")?.readOnly).toBe(false);
    expect(porId.get("mcp.prueba.escribir_dato")?.disponibleParaAgentesCliente).toBe(false);
    expect(porId.get("mcp.prueba.escribir_dato")?.inputSchema).toMatchObject({
      type: "object",
      properties: { clave: { type: "string" } },
    });
  });

  it("rechaza al descubrir una herramienta con palabras clave fuera del subconjunto, con motivo", () => {
    const rechazo = proveedor.rechazadas.find((r) => r.nombre === "patron_no_soportado");
    expect(rechazo?.motivo).toContain("pattern");
    expect(registro.has("mcp.prueba.patron_no_soportado")).toBe(false);
  });

  it("ejecuta una herramienta de solo lectura y devuelve dato no confiable con origen", async () => {
    const r = await registro.call("mcp.prueba.leer_estado", {}, agente);
    expect(r).toMatchObject({
      ok: true,
      value: {
        tipo: "dato_no_confiable",
        origen: { servidor: "prueba", herramienta: "leer_estado" },
        contenido: [{ tipo: "texto", texto: "estado: ok" }],
      },
      meta: { id: "mcp.prueba.leer_estado", origen: "mcp", untrusted: true },
    });
  });

  it("rechaza argumentos inválidos sin llamar al servidor", async () => {
    const antes = llamadasAlServidor.mock.calls.length;
    const r = await registro.call("mcp.prueba.eco_numero", { cantidad: "no es número" }, interno);
    expect(r).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
    expect(llamadasAlServidor.mock.calls.length).toBe(antes);
  });

  it("no expone ni ejecuta una herramienta de escritura para un agente de cliente", async () => {
    expect(registro.has("mcp.prueba.escribir_dato")).toBe(true);
    expect(proveedor.disponibleParaAgentesCliente("mcp.prueba.escribir_dato")).toBe(false);
    const antes = llamadasAlServidor.mock.calls.length;
    const bloqueada = await registro.call("mcp.prueba.escribir_dato", { clave: "a" }, agente);
    expect(bloqueada).toMatchObject({ ok: false, code: "HERRAMIENTA_NO_DISPONIBLE" });
    expect(llamadasAlServidor.mock.calls.length).toBe(antes);
  });

  it("ejecuta una herramienta de escritura para un agente interno", async () => {
    const r = await registro.call("mcp.prueba.escribir_dato", { clave: "abc" }, interno);
    expect(r).toMatchObject({ ok: true, value: { contenido: [{ tipo: "texto", texto: "escrito:abc" }] } });
  });

  it("oculta organizationId al modelo e inyecta el del contexto del servidor", async () => {
    const def = proveedor.list().find((d) => d.id === "mcp.prueba.con_organizacion");
    expect(def?.inputSchema.properties).not.toHaveProperty("organizationId");
    expect(def?.inputSchema.required ?? []).not.toContain("organizationId");

    // El modelo intenta fijar otra organización: el valor del contexto gana.
    const r = await registro.call(
      "mcp.prueba.con_organizacion",
      { consulta: "hola", organizationId: "otra-org" },
      agente,
    );
    expect(r).toMatchObject({ ok: true, value: { contenido: [{ tipo: "texto", texto: `org:${ORG_SERVIDOR};q:hola` }] } });
  });

  it("no envía organizationId al servidor si la herramienta no lo declara", async () => {
    llamadasAlServidor.mockClear();
    await registro.call("mcp.prueba.leer_estado", { organizationId: "otra-org" }, agente);
    const argumentos = llamadasAlServidor.mock.calls[0]?.[1];
    expect(argumentos).toEqual({});
  });

  it("corta una llamada que supera el tiempo máximo con TOOL_TIMEOUT", async () => {
    const lento = await crearProveedorHerramientasMcp({ conexion, timeoutMs: 300 });
    const registroLento = createToolRegistry([lento], { timers: systemTimers });
    const inicio = Date.now();
    const r = await registroLento.call("mcp.prueba.lento", {}, interno);
    expect(r).toMatchObject({ ok: false, code: "TOOL_TIMEOUT" });
    expect(Date.now() - inicio).toBeLessThan(1_500);
  });

  it("trunca un resultado grande y respeta el tope de bytes del serializado final", async () => {
    const pequeno = await crearProveedorHerramientasMcp({ conexion, maxResultBytes: 4_096 });
    const registroPequeno = createToolRegistry([pequeno], { timers: systemTimers });
    const r = await registroPequeno.call("mcp.prueba.grande", { caracteres: 200_000 }, interno);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.truncado).toBe(true);
    expect(r.meta.bytes).toBeLessThanOrEqual(4_096);
    expect(JSON.stringify(r.value)).toContain("TRUNCADO");
  });

  it("rechaza registrar dos servidores con el mismo nombre (id duplicado)", async () => {
    const otro = await arrancarServidorHttp(TOKEN);
    const conexionDuplicada = await conectar(otro.url, "prueba");
    try {
      const p1 = await crearProveedorHerramientasMcp({ conexion });
      const p2 = await crearProveedorHerramientasMcp({ conexion: conexionDuplicada });
      expect(() => createToolRegistry([p1, p2], { timers: systemTimers })).toThrow(
        "Herramienta duplicada: mcp.prueba.leer_estado",
      );
    } finally {
      await conexionDuplicada.close();
      await otro.cerrar();
    }
  });

  it("acepta dos servidores con nombres distintos y sus ids no chocan", async () => {
    const otro = await arrancarServidorHttp(TOKEN);
    const conexionOtra = await conectar(otro.url, "otro");
    try {
      const p1 = await crearProveedorHerramientasMcp({ conexion });
      const p2 = await crearProveedorHerramientasMcp({ conexion: conexionOtra });
      const reg = createToolRegistry([p1, p2], { timers: systemTimers });
      expect(reg.has("mcp.prueba.leer_estado")).toBe(true);
      expect(reg.has("mcp.otro.leer_estado")).toBe(true);
    } finally {
      await conexionOtra.close();
      await otro.cerrar();
    }
  });

  it("rechaza un nombre de servidor que no cabe en el formato del id", async () => {
    const conexionMala = await conectar(servidor.url, "mi-servidor");
    try {
      await expect(crearProveedorHerramientasMcp({ conexion: conexionMala })).rejects.toMatchObject({
        codigo: "CONFIG_INVALIDA",
      });
    } finally {
      await conexionMala.close();
    }
  });

  it("un error del servidor se devuelve sin el texto del servidor ni secretos", async () => {
    const r = await registro.call("mcp.prueba.fallar", {}, interno);
    expect(r).toMatchObject({ ok: true, value: { esError: true } });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });
});
