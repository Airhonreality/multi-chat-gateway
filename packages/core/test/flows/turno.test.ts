import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "@agency/contracts";
import {
  CAMPO_RESPUESTA,
  catalogoDeLectura,
  contextoDeFlujo,
  createToolRegistry,
  decisionDeFlujo,
  ejecutarTurnoFlujo,
  internalToolProvider,
  type ContextoTurnoFlujo,
} from "../../src";
import { CATALOGO, FLUJO_EJEMPLO, RECEPCIONISTA, REDACTOR, ScriptedLLM, fakeTimers, StepClock } from "./fixtures";

const PRICING = {
  analyzer: { inputPerMTokMicroUsd: 1_000_000, outputPerMTokMicroUsd: 4_000_000 },
  generator: { inputPerMTokMicroUsd: 3_000_000, outputPerMTokMicroUsd: 15_000_000 },
  validator: { inputPerMTokMicroUsd: 1_000_000, outputPerMTokMicroUsd: 4_000_000 },
};

const VALIDACION = {
  prohibitedTerms: ["garantía total"],
  language: "es",
  maxTextLength: 1000,
  allowedDigits: [],
  internalNotes: null,
  staleAfterDays: 30,
};

function contextoServidor(): ContextoTurnoFlujo {
  return {
    organizationId: "org-1",
    projectId: null,
    clock: new StepClock(0),
    catalog: {} as ContextoTurnoFlujo["catalog"],
    projects: {} as ContextoTurnoFlujo["projects"],
    documents: { search: async () => [] },
    staleAfterDays: 30,
    agenteDeCliente: true,
  };
}

describe("ejecutarTurnoFlujo", () => {
  it("un LLM por agente, observador con entrada y salida de cada nodo, y arista tomada", async () => {
    const llmRecepcion = new ScriptedLLM([{ value: { type: "final", output: { intencion: "otro", urgente: false } } }]);
    const llmRedaccion = new ScriptedLLM([{ value: { type: "final", output: { respuesta: "Hola, ¿en qué le ayudo?" } } }]);
    const eventos: string[] = [];
    const agentes = new Map([
      [RECEPCIONISTA.id, RECEPCIONISTA],
      [REDACTOR.id, { ...REDACTOR, instrucciones: "Responde a: {{entrada.texto}}" }],
    ]);
    const resultado = await ejecutarTurnoFlujo({
      flow: {
        id: "dos_nodos",
        nombre: "Dos nodos",
        entrada: "recepcion",
        nodos: [
          { id: "recepcion", agenteId: "recepcionista", final: false },
          { id: "redaccion", agenteId: "redactor", final: true },
        ],
        aristas: [{ desde: "recepcion", hacia: "redaccion", condicion: { campo: "intencion", operador: "igual", valor: "otro" } }],
        presupuestoMs: 15_000,
      },
      catalog: { agents: agentes, tools: new Map() },
      tools: createToolRegistry<ContextoTurnoFlujo, unknown>([internalToolProvider], { timers: fakeTimers(0) }),
      llmPara: (agente) => (agente.id === RECEPCIONISTA.id ? llmRecepcion : llmRedaccion),
      contexto: {},
      texto: "Hola",
      toolContext: contextoServidor(),
      clock: new StepClock(0),
      timers: fakeTimers(0),
      pricing: PRICING,
      registrarCoste: async () => undefined,
      validacion: VALIDACION,
      observador: {
        nodoIniciado: (e) => eventos.push(`inicio:${e.nodoId}`),
        nodoTerminado: (e) => eventos.push(`fin:${e.nodoId}`),
        aristaTomada: (e) => eventos.push(`arista:${e.desde}->${e.hacia}`),
      },
    });

    expect(resultado.ok).toBe(true);
    expect(resultado.replyText).toBe("Hola, ¿en qué le ayudo?");
    expect(llmRecepcion.calls).toHaveLength(1);
    expect(llmRedaccion.calls).toHaveLength(1);
    expect(eventos).toEqual(["inicio:recepcion", "fin:recepcion", "arista:recepcion->redaccion", "inicio:redaccion", "fin:redaccion"]);
    expect(resultado.recorrido).toEqual(["recepcion", "redaccion"]);
    expect(resultado.costeMicroUsd).toBeGreaterThan(0n);
  });

  it("el coste estimado se registra por llamada, también en un flujo con error", async () => {
    const llm = new ScriptedLLM([{ value: { type: "final", output: { intencion: "otro" } } }]);
    const registrados: bigint[] = [];
    const resultado = await ejecutarTurnoFlujo({
      flow: FLUJO_EJEMPLO,
      catalog: catalogoDeLectura([], []),
      tools: createToolRegistry<ContextoTurnoFlujo, unknown>([], { timers: fakeTimers(0) }),
      llmPara: () => llm,
      contexto: {},
      texto: "Hola",
      toolContext: contextoServidor(),
      clock: new StepClock(0),
      timers: fakeTimers(0),
      pricing: PRICING,
      registrarCoste: async (c) => {
        registrados.push(c);
      },
      validacion: VALIDACION,
    });

    expect(resultado.ok).toBe(false);
    expect(resultado.fallo?.codigo).toBe("FLOW_INVALID");
    expect(registrados).toHaveLength(0);
    expect(resultado.costeMicroUsd).toBe(0n);
  });

  it("nodo final sin campo respuesta: FLOW_SIN_RESPUESTA y sin texto que validar", async () => {
    const llm = new ScriptedLLM([{ value: { type: "final", output: { otro: "x" } } }]);
    const sinRespuesta = {
      ...REDACTOR,
      instrucciones: "Responde a: {{entrada.texto}}",
      salida: [{ tipo: "texto" as const, nombre: "otro", descripcion: "", requerido: true }],
    };
    const resultado = await ejecutarTurnoFlujo({
      flow: { ...FLUJO_EJEMPLO, nodos: [{ id: "redaccion", agenteId: "redactor", final: true }], aristas: [], entrada: "redaccion" },
      catalog: { agents: new Map([["redactor", sinRespuesta]]), tools: new Map() },
      tools: createToolRegistry<ContextoTurnoFlujo, unknown>([], { timers: fakeTimers(0) }),
      llmPara: () => llm,
      contexto: {},
      texto: "Hola",
      toolContext: contextoServidor(),
      clock: new StepClock(0),
      timers: fakeTimers(0),
      pricing: PRICING,
      registrarCoste: async () => undefined,
      validacion: VALIDACION,
    });
    expect(resultado.fallo).toMatchObject({ codigo: "FLOW_SIN_RESPUESTA", nodoId: "redaccion" });
    expect(resultado.replyText).toBeNull();
    expect(CAMPO_RESPUESTA).toBe("respuesta");
  });
});

describe("contexto, catálogo y decisión", () => {
  it("contextoDeFlujo resuelve cada origen del turno y deja null lo que no hay", () => {
    const agente = { ...RECEPCIONISTA, fuentes: [
      { id: "cliente", descripcion: "", origen: "mensaje_entrante" as const },
      { id: "perfil", descripcion: "", origen: "contacto" as const },
      { id: "proyecto", descripcion: "", origen: "proyecto" as const },
    ] };
    const contexto = contextoDeFlujo([agente], {
      customerText: "Hola",
      window: [],
      contactName: "Ana",
      contactSegment: "lead",
      projectName: null,
    });
    expect(contexto).toEqual({ cliente: "Hola", perfil: { nombre: "Ana", segmento: "lead" }, proyecto: null });
  });

  it("catalogoDeLectura deja fuera las herramientas de escritura", () => {
    const lectura: ToolDefinition = { id: "mcp.docs.buscar", origen: "mcp", descripcion: "", inputSchema: { type: "object" }, readOnly: true, timeoutMs: 1000, maxResultBytes: 4096 };
    const escritura: ToolDefinition = { ...lectura, id: "mcp.docs.crear", readOnly: false };
    expect([...catalogoDeLectura([], [lectura, escritura]).tools.keys()]).toEqual(["mcp.docs.buscar"]);
  });

  it("sin hallazgos bloqueantes es borrador; con bloqueo, escalado", () => {
    expect(decisionDeFlujo([])).toEqual({ kind: "draft", mode: "draft_only", reasons: ["flujo_borrador"] });
    expect(decisionDeFlujo([{ ruleCode: "GROUNDING_MONEY", severity: "block", detail: {} }]).kind).toBe("escalate");
  });
});
