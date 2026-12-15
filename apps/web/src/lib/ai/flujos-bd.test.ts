import { describe, expect, it, vi } from "vitest";
import { AgentesAdminError, createToolRegistry, ejecutarTurnoFlujo, catalogoDeLectura, contextoDeFlujo, type ContextoTurnoFlujo, type LLMPort } from "@agency/core";
import type { AgentDefinition, FlowDefinition } from "@agency/contracts";
import type { ToolSourceWithTools } from "@agency/db";
import { abrirFuenteBdParaTurno, type FuenteBdAbrir } from "./flujos-bd";
import { herramientasDeFuentes } from "./flujos";

/* Herramientas base_datos del turno: omisión con motivo, organización del servidor y resultado en el turno. */

const ORG = "org-servidor";
const SECRETO = "bd_productos";
const CONFIG = {
  esquema: "public",
  limiteFilas: 5,
  tiempoMaxMs: 2000,
  tablas: [
    {
      nombre: "productos",
      tieneOrganizationId: true,
      columnas: ["sku", "nombre"],
      filtros: [{ columna: "nombre", operadores: ["contiene"] }],
    },
  ],
};
const ID = "base_datos.productos.buscar";
const ID_ESCRITURA = "base_datos.productos.borrar";
/** Esquema como lo genera core para una tabla con un filtro `contiene` y `limite`. */
const ESQUEMA_BUSQUEDA = {
  type: "object" as const,
  properties: {
    nombre__contiene: { type: "string" as const, maxLength: 500 },
    limite: { type: "integer" as const, minimum: 1, maximum: 5 },
  },
  additionalProperties: false,
};

function fakeSecretos(conSecreto: boolean) {
  return {
    get: vi.fn(async ({ name }: { organizationId: string; name: string }) => {
      if (!conSecreto) throw new Error(`Secreto no configurado: ${name}`);
      return "postgres://lector:CLAVE-REAL@host/db";
    }),
  };
}

/** Proveedor de la base simulado: una herramienta de productos y las llamadas que recibe. */
function fakeAbrir(opciones: { listaIds?: string[]; error?: unknown } = {}) {
  const llamadas: Array<{ id: string; args: unknown; ctx: unknown }> = [];
  const cerrar = vi.fn(async () => undefined);
  const abrir = vi.fn(async () => {
    if (opciones.error) throw opciones.error;
    const ids = opciones.listaIds ?? [ID];
    return {
      proveedor: {
        origen: "base_datos" as const,
        list: () =>
          ids.map((id) => ({
            id,
            origen: "base_datos" as const,
            descripcion: "Busca productos",
            inputSchema: ESQUEMA_BUSQUEDA,
            readOnly: true,
            timeoutMs: 2000,
            maxResultBytes: 200_000,
          })),
        call: async (id: string, args: unknown, ctx: unknown) => {
          llamadas.push({ id, args, ctx });
          return { ok: true as const, value: { tabla: "productos", filas: [{ sku: "LMP-01", nombre: "Lámpara Solar Nómada" }], truncado: false } };
        },
      },
      cerrar,
    };
  });
  return { abrir: abrir as unknown as FuenteBdAbrir, llamadas, cerrar };
}

const FUENTE = {
  nombre: "catalogo",
  config: CONFIG as Record<string, unknown>,
  secretRefs: [{ campo: "conexion", secreto: SECRETO }],
  habilitadas: [{ id: ID, readOnly: true }],
};

describe("abrirFuenteBdParaTurno", () => {
  it("sin secreto de conexión registrado: se omite con motivo y no se abre nada", async () => {
    const { abrir } = fakeAbrir();
    const r = await abrirFuenteBdParaTurno({ ...FUENTE, secretRefs: [] }, { organizationId: ORG, secretos: fakeSecretos(true), abrir });
    expect(r).toEqual({ kind: "omitida", motivo: "La fuente no tiene secreto de conexión registrado", omitidas: [] });
    expect(abrir).not.toHaveBeenCalled();
  });

  it("secreto de conexión no disponible: se omite nombrando el secreto, sin lanzar ni abrir la base", async () => {
    const { abrir } = fakeAbrir();
    const r = await abrirFuenteBdParaTurno(FUENTE, { organizationId: ORG, secretos: fakeSecretos(false), abrir });
    expect(r).toEqual({ kind: "omitida", motivo: `No está disponible el secreto de conexión ${SECRETO}`, omitidas: [] });
    expect(abrir).not.toHaveBeenCalled();
  });

  it("error de conexión: el motivo no reenvía el mensaje original (puede llevar la cadena de conexión)", async () => {
    const { abrir } = fakeAbrir({ error: new Error("fallo en postgres://lector:CLAVE-REAL@host/db") });
    const r = await abrirFuenteBdParaTurno(FUENTE, { organizationId: ORG, secretos: fakeSecretos(true), abrir });
    expect(r).toMatchObject({ kind: "omitida", motivo: "No se pudo abrir la conexión de solo lectura de la base" });
    expect(JSON.stringify(r)).not.toContain("CLAVE-REAL");
  });

  it("la base no pasa la verificación de solo lectura: el motivo es el de la capa de agentes", async () => {
    const { abrir } = fakeAbrir({ error: new AgentesAdminError("FUENTE_BD_NO_SOLO_LECTURA", "El usuario de la conexión tiene BYPASSRLS") });
    const r = await abrirFuenteBdParaTurno(FUENTE, { organizationId: ORG, secretos: fakeSecretos(true), abrir });
    expect(r).toMatchObject({ kind: "omitida", motivo: expect.stringContaining("El usuario de la conexión tiene BYPASSRLS") });
  });

  it("una herramienta habilitada que la base ya no admite se omite con motivo y el resto sigue", async () => {
    const { abrir } = fakeAbrir({ listaIds: [] });
    const r = await abrirFuenteBdParaTurno(FUENTE, { organizationId: ORG, secretos: fakeSecretos(true), abrir });
    expect(r).toMatchObject({
      kind: "omitida",
      motivo: "No hay herramientas de solo lectura disponibles",
      omitidas: [{ origen: ID, motivo: expect.stringContaining("vuelve a descubrir") }],
    });
  });

  it("solo expone las herramientas habilitadas y la organización la fija el servidor, no el modelo", async () => {
    const { abrir, llamadas } = fakeAbrir({ listaIds: [ID, "base_datos.otra.buscar"] });
    const r = await abrirFuenteBdParaTurno(
      { ...FUENTE, habilitadas: [{ id: ID, readOnly: true }, { id: ID_ESCRITURA, readOnly: false }] },
      { organizationId: ORG, secretos: fakeSecretos(true), abrir },
    );
    if (r.kind !== "abierta") throw new Error("debía abrirse");
    expect(r.proveedor.list().map((d) => d.id)).toEqual([ID]);
    expect(r.omitidas).toEqual([{ origen: ID_ESCRITURA, motivo: "herramienta de escritura: no se expone a agentes de cliente" }]);

    // El modelo intenta enviar otra organización en los argumentos: el proveedor llama con la del servidor.
    const salida = await r.proveedor.call(ID, { nombre__contiene: "lámpara", organization_id: "otra-org" }, {} as ContextoTurnoFlujo);
    expect(salida.ok).toBe(true);
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0]?.ctx).toEqual({ organizationId: ORG });
    expect(abrir).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG, secreto: SECRETO }));
  });

  it("una herramienta que no está en la lista del proveedor no se puede invocar", async () => {
    const { abrir, llamadas } = fakeAbrir();
    const r = await abrirFuenteBdParaTurno(FUENTE, { organizationId: ORG, secretos: fakeSecretos(true), abrir });
    if (r.kind !== "abierta") throw new Error("debía abrirse");
    const salida = await r.proveedor.call("base_datos.otra.buscar", {}, {} as ContextoTurnoFlujo);
    expect(salida).toEqual({ ok: false, code: "UNKNOWN_TOOL", message: "Herramienta no registrada" });
    expect(llamadas).toHaveLength(0);
  });
});

describe("herramientas base_datos en el turno", () => {
  const fuenteRegistrada = (habilitada: boolean): ToolSourceWithTools => ({
    source: {
      id: "src-1",
      organizationId: ORG,
      name: "catalogo",
      kind: "base_datos",
      config: CONFIG,
      secretRefs: [{ campo: "conexion", secreto: SECRETO }],
      enabled: true,
      updatedAt: new Date("2026-12-15T10:00:00Z"),
    },
    tools: [
      {
        id: "t-1",
        sourceId: "src-1",
        toolId: ID,
        inputSchema: ESQUEMA_BUSQUEDA,
        readOnly: true,
        enabled: habilitada,
      },
    ],
  });

  it("con la herramienta habilitada, el registro del turno la incluye y la llamada devuelve el resultado", async () => {
    const { abrir } = fakeAbrir();
    const turno = await herramientasDeFuentes({ entorno: {}, secretos: fakeSecretos(true), abrirBaseDatos: abrir }, ORG, [fuenteRegistrada(true)]);
    expect(turno.proveedores.map((p) => p.origen)).toEqual(["interna", "base_datos"]);
    const registro = createToolRegistry<ContextoTurnoFlujo, unknown>(turno.proveedores, { timers: { start: () => ({ elapsed: new Promise<void>(() => undefined), cancel: () => undefined }) } });
    expect(registro.has(ID)).toBe(true);
    const resultado = await registro.call(ID, { nombre__contiene: "lámpara" }, { organizationId: ORG } as ContextoTurnoFlujo);
    expect(resultado.ok).toBe(true);
    await turno.liberar();
  });

  it("sin herramientas habilitadas la fuente ni se abre", async () => {
    const { abrir } = fakeAbrir();
    const turno = await herramientasDeFuentes({ entorno: {}, secretos: fakeSecretos(true), abrirBaseDatos: abrir }, ORG, [fuenteRegistrada(false)]);
    expect(abrir).not.toHaveBeenCalled();
    expect(turno.omitidas).toEqual([]);
    expect(turno.proveedores).toHaveLength(1);
  });

  it("si falta el secreto, el turno sigue sin la herramienta y registra el motivo", async () => {
    const { abrir } = fakeAbrir();
    const turno = await herramientasDeFuentes({ entorno: {}, secretos: fakeSecretos(false), abrirBaseDatos: abrir }, ORG, [fuenteRegistrada(true)]);
    expect(turno.proveedores.map((p) => p.origen)).toEqual(["interna"]);
    expect(turno.omitidas).toEqual([{ origen: "base_datos.catalogo", motivo: `No está disponible el secreto de conexión ${SECRETO}` }]);
  });

  it("el resultado de la herramienta entra en el estado del turno y el validador lo recibe", async () => {
    const { abrir } = fakeAbrir();
    const turno = await herramientasDeFuentes({ entorno: {}, secretos: fakeSecretos(true), abrirBaseDatos: abrir }, ORG, [fuenteRegistrada(true)]);
    const tools = createToolRegistry<ContextoTurnoFlujo, unknown>(turno.proveedores, { timers: { start: () => ({ elapsed: new Promise<void>(() => undefined), cancel: () => undefined }) } });

    const agente: AgentDefinition = {
      id: "consultor",
      nombre: "Consultor",
      modelo: { conexionId: "conexion-1", rol: "generator", nombreModelo: "modelo-de-prueba" },
      instrucciones: "Busca el producto: {{entrada.texto}}",
      fuentes: [],
      herramientas: [ID],
      salida: [{ tipo: "texto", nombre: "respuesta", descripcion: "", requerido: true, maxLength: 500 }],
      maxPasos: 2,
      timeoutLlamadaMs: 5000,
    };
    const flujo: FlowDefinition = {
      id: "catalogo",
      nombre: "Catálogo",
      entrada: "consulta",
      nodos: [{ id: "consulta", agenteId: "consultor", final: true }],
      aristas: [],
      presupuestoMs: 10000,
    };
    const pasos: unknown[] = [
      { type: "tool_call", herramienta: ID, argumentos: { nombre__contiene: "lámpara" } },
      { type: "final", output: { respuesta: "Sí, la Lámpara Solar Nómada está en nuestro catálogo (LMP-01)." } },
    ];
    const llm: LLMPort = {
      generateStructured: vi.fn(async (args: { schema: { safeParse: (v: unknown) => { success: boolean; data?: unknown } } }) => {
        const paso = pasos.shift();
        const parsed = args.schema.safeParse(paso);
        return parsed.success ? { ok: true as const, value: parsed.data } : { ok: false as const, error: { code: "SCHEMA", message: "no valida" } };
      }),
    } as unknown as LLMPort;

    const clock = { now: () => new Date("2026-12-15T10:00:00Z") };
    const timers = { start: () => ({ elapsed: new Promise<void>(() => undefined), cancel: () => undefined }) };
    const resultado = await ejecutarTurnoFlujo({
      flow: flujo,
      catalog: catalogoDeLectura([agente], tools.list()),
      tools,
      llmPara: () => llm,
      contexto: contextoDeFlujo([agente], { customerText: "¿Tienen la lámpara?", window: [], contactName: null, contactSegment: null, projectName: null }),
      texto: "¿Tienen la lámpara?",
      toolContext: {
        organizationId: ORG,
        projectId: null,
        clock,
        catalog: {} as never,
        projects: {} as never,
        documents: {} as never,
        staleAfterDays: 30,
        agenteDeCliente: true,
      } as ContextoTurnoFlujo,
      clock,
      timers,
      pricing: { analyzer: { inputPerMTokMicroUsd: 0, outputPerMTokMicroUsd: 0 }, generator: { inputPerMTokMicroUsd: 0, outputPerMTokMicroUsd: 0 }, validator: { inputPerMTokMicroUsd: 0, outputPerMTokMicroUsd: 0 } },
      registrarCoste: async () => undefined,
      validacion: { prohibitedTerms: [], language: "es", maxTextLength: 1000, allowedDigits: [], internalNotes: null, staleAfterDays: 30 },
    });

    const llamada = resultado.llamadas.find((l) => l.herramienta === ID);
    expect(llamada).toMatchObject({ ok: true, codigo: null, nodoId: "consulta" });
    expect(JSON.stringify(llamada?.valor)).toContain("Lámpara Solar Nómada");
    // La respuesta cita un identificador que sí está en el resultado: el validador de disponibilidad no bloquea.
    expect(resultado.hallazgos.filter((h) => h.severity === "block")).toEqual([]);
    expect(resultado.replyText).toContain("LMP-01");
  });
});
