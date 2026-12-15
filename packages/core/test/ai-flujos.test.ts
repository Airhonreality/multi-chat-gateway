import { describe, expect, it } from "vitest";
import type { AgentDefinition, FlowDefinition, ToolDefinition } from "@agency/contracts";
import {
  catalogoDeLectura,
  createToolRegistry,
  internalToolProvider,
  runAiPipeline,
  type FlujosPort,
  type SeleccionFlujo,
} from "../src";
import { ScriptedLLM, ManualTimers, baseConfig, buildWorld, CONV_ID, type Responder } from "./ai/fakes";
import { ORG } from "./fakes";

/*
 * Selección del flujo activo en el pipeline (E14, sección 3). Sin flujo activo, o si el flujo no se
 * puede ejecutar, responde E9. Un flujo nunca envía: su respuesta queda como borrador.
 */

const ANALYSIS = {
  intent: "greeting",
  sentiment: "positive",
  urgency: "normal",
  language: "es",
  entities: { productMentions: [], quantities: [], dates: [] },
  requiresCatalog: false,
  requiresHuman: false,
  reasons: [],
};
const FINAL = (replyText: string) => ({ type: "final", output: { replyText, citations: [], actions: [], confidence: 0.9 } });
const JUDGE_OK = { tone: "ok", overpromise: false, mentionsUnverifiedFact: false, verdict: "approve", feedback: "" };
const RUN = { organizationId: ORG, conversationId: CONV_ID };

const e9Responder = (texto: string): Responder => (role) => {
  if (role === "analyzer") return ANALYSIS;
  if (role === "validator") return JUDGE_OK;
  return FINAL(texto);
};

const REDACTOR: AgentDefinition = {
  id: "redactor",
  nombre: "Redactor",
  modelo: { conexionId: "conexion-1", rol: "generator", nombreModelo: "modelo-de-prueba" },
  instrucciones: "Responde a: {{entrada.texto}}",
  fuentes: [],
  herramientas: [],
  salida: [{ tipo: "texto", nombre: "respuesta", descripcion: "", requerido: true, maxLength: 500 }],
  maxPasos: 1,
  timeoutLlamadaMs: 5000,
};

const FLUJO: FlowDefinition = {
  id: "atencion_simple",
  nombre: "Atención simple",
  entrada: "redaccion",
  nodos: [{ id: "redaccion", agenteId: "redactor", final: true }],
  aristas: [],
  presupuestoMs: 15_000,
};

const timers = new ManualTimers();

/** Selección válida con el flujo y un LLM dado. */
function seleccionValida(llm: ScriptedLLM, flow: FlowDefinition = FLUJO, agentes: AgentDefinition[] = [REDACTOR]): SeleccionFlujo {
  const registry = createToolRegistry([internalToolProvider], { timers });
  return {
    kind: "flujo",
    slug: flow.id,
    flowVersionId: "fv-1",
    version: 1,
    flow,
    catalog: catalogoDeLectura(agentes, []),
    tools: registry,
    llmPara: () => llm,
    agentes: agentes.map((a) => ({ slug: a.id, version: 1 })),
    herramientasOmitidas: [],
    liberar: async () => undefined,
  };
}

const selectorDe = (seleccion: SeleccionFlujo): FlujosPort => ({ seleccionar: async () => seleccion });

describe("pipeline con flujo activo", () => {
  it("sin flujo activo: responde el pipeline E9 y registra el motor", async () => {
    const llm = new ScriptedLLM(e9Responder("Hola, ¿en qué puedo ayudarle?"));
    const world = buildWorld({ llm, flujos: selectorDe({ kind: "sin_flujo" }) });

    const outcome = await runAiPipeline(RUN, world.ports, baseConfig());

    expect(outcome.status).toBe("sent");
    const run = world.runs.runs.get(outcome.runId) as unknown as { finished: { output: Record<string, unknown> } };
    expect(run.finished.output).toMatchObject({ motor: "e9", motivoFallback: null });
  });

  it("sin selector (producción en mock): comportamiento E9 idéntico", async () => {
    const llm = new ScriptedLLM(e9Responder("Hola."));
    const world = buildWorld({ llm });

    const outcome = await runAiPipeline(RUN, world.ports, baseConfig());

    expect(outcome.status).toBe("sent");
    expect(llm.callsFor("analyzer")).toHaveLength(1);
  });

  it("flujo válido: su respuesta queda como borrador, nunca se envía, y no pasa por el analizador E9", async () => {
    const llm = new ScriptedLLM((role) => {
      if (role !== "generator") throw new Error(`rol inesperado: ${role}`);
      return { type: "final", output: { respuesta: "Hola, ¿en qué puedo ayudarle?" } };
    });
    const world = buildWorld({ llm, flujos: selectorDe(seleccionValida(llm)) });

    const outcome = await runAiPipeline(RUN, world.ports, baseConfig());

    expect(outcome).toMatchObject({ status: "draft" });
    expect(outcome.status === "draft" && outcome.reason).toContain("flujo_borrador");
    expect(world.outbox.items.size).toBe(0);
    const [draft] = [...world.drafts.items.values()];
    expect(draft).toMatchObject({ body: "Hola, ¿en qué puedo ayudarle?", status: "pending" });
    expect(llm.callsFor("analyzer")).toHaveLength(0);
    const run = world.runs.runs.get(outcome.status === "draft" ? outcome.runId : "") as unknown as { finished: { output: Record<string, unknown> } };
    expect(run.finished.output).toMatchObject({ motor: "flujo", flujo: { slug: "atencion_simple", version: 1 } });
  });

  it("flujo inválido (agente inexistente): cae en E9 y registra FLOW_INVALID", async () => {
    const llm = new ScriptedLLM(e9Responder("Hola, buenas tardes."));
    const world = buildWorld({ llm, flujos: selectorDe(seleccionValida(llm, FLUJO, [])) });

    const outcome = await runAiPipeline(RUN, world.ports, baseConfig());

    expect(outcome.status).toBe("sent");
    expect(llm.callsFor("analyzer")).toHaveLength(1);
    const run = world.runs.runs.get(outcome.runId) as unknown as { finished: { output: Record<string, unknown> } };
    expect(run.finished.output).toMatchObject({ motor: "e9" });
    expect(String(run.finished.output.motivoFallback)).toMatch(/^FLOW_INVALID/);
  });

  it("nodo final sin campo respuesta: cae en E9 con motivo", async () => {
    const llm = new ScriptedLLM((role) => {
      if (role === "analyzer") return ANALYSIS;
      if (role === "validator") return JUDGE_OK;
      if (role === "generator") return FINAL("Hola.");
      throw new Error(role);
    });
    const sinCampo: AgentDefinition = {
      ...REDACTOR,
      salida: [{ tipo: "texto", nombre: "otro_campo", descripcion: "", requerido: true, maxLength: 500 }],
    };
    const flujoLlm = new ScriptedLLM(() => ({ type: "final", output: { otro_campo: "algo" } }));
    const world = buildWorld({ llm, flujos: selectorDe(seleccionValida(flujoLlm, FLUJO, [sinCampo])) });

    const outcome = await runAiPipeline(RUN, world.ports, baseConfig());

    expect(outcome.status).toBe("sent");
    const run = world.runs.runs.get(outcome.runId) as unknown as { finished: { output: Record<string, unknown> } };
    expect(run.finished.output.motivoFallback).toBe("FLOW_SIN_RESPUESTA en redaccion");
  });

  it("el selector falla: responde E9 y registra el motivo, sin dejar de responder", async () => {
    const llm = new ScriptedLLM(e9Responder("Hola."));
    const flujos: FlujosPort = {
      seleccionar: async () => {
        throw new Error("base caída");
      },
    };
    const world = buildWorld({ llm, flujos });

    const outcome = await runAiPipeline(RUN, world.ports, baseConfig());

    expect(outcome.status).toBe("sent");
    const run = world.runs.runs.get(outcome.runId) as unknown as { finished: { output: Record<string, unknown> } };
    expect(run.finished.output).toMatchObject({ motor: "e9", motivoFallback: "No se pudo leer la configuración del flujo activo" });
  });

  it("la respuesta del flujo con una cifra no verificada se escala, no se envía", async () => {
    const llm = new ScriptedLLM(() => ({ type: "final", output: { respuesta: "Cuesta 999 €." } }));
    const world = buildWorld({ llm, flujos: selectorDe(seleccionValida(llm)) });

    const outcome = await runAiPipeline(RUN, world.ports, baseConfig());

    expect(outcome).toMatchObject({ status: "escalated", reason: "validator_rejected" });
    expect(world.outbox.items.size).toBe(0);
    expect(llm.callsFor("analyzer")).toHaveLength(0);
  });
});

describe("herramientas del flujo", () => {
  const LECTURA: ToolDefinition = {
    id: "mcp.docs.buscar",
    origen: "mcp",
    descripcion: "Busca documentos",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    readOnly: true,
    timeoutMs: 1000,
    maxResultBytes: 4096,
  };
  const ESCRITURA: ToolDefinition = { ...LECTURA, id: "mcp.docs.borrar", descripcion: "Borra", readOnly: false };

  it("el catálogo del turno solo incluye herramientas de solo lectura", () => {
    const catalogo = catalogoDeLectura([], [LECTURA, ESCRITURA]);
    expect([...catalogo.tools.keys()]).toEqual(["mcp.docs.buscar"]);
  });
});
