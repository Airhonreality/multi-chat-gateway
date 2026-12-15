import type { z } from "zod";
import type { AgentDefinition, AiRole, FlowDefinition, ToolDefinition } from "@agency/contracts";
import type { Clock, LLMPort, Result } from "../ports";
import { estimateCostMicroUsd, type PricingByRole } from "../ai/budget";
import type { Finding, Figure } from "../ai/grounding";
import type { TimerPort } from "../ai/ports";
import type { ToolRegistry } from "../ai/tool-registry";
import type { ToolContext } from "../ai/tools";
import { feedbackFor, hasBlock, validateDeterministic } from "../ai/validator";
import type { Decision } from "../ai/policy";
import { executeFlow, type FlowObserver, type FlowRunResult, type ToolInvocation } from "./execute";
import type { FlowCatalog } from "./validate";

/*
 * Turno de un flujo publicado (docs/decisions/e14-agentes-mcp.md, secciones 3, 4 y 6).
 *
 * Este módulo no lee bases de datos ni red: recibe el flujo, el catálogo de agentes y herramientas,
 * los LLM por agente y el contexto del servidor. El caso de uso del pipeline (ai/pipeline.ts) y la
 * prueba de la CLI usan el mismo camino, así la prueba mide lo que se ejecuta en producción.
 */

/** Clave de app_settings con el slug del flujo activo. Ausente o null = pipeline E9. */
export const CLAVE_FLUJO_ACTIVO = "flujo_activo";

/** Campo de la salida del nodo final que contiene la respuesta para el cliente. */
export const CAMPO_RESPUESTA = "respuesta";

/** Contexto del servidor para las herramientas de un turno. Nunca lo escribe el modelo. */
export interface ContextoTurnoFlujo extends ToolContext {
  /** Siempre true en un turno de cliente: solo herramientas de solo lectura. */
  agenteDeCliente: boolean;
}

/** Puertos de selección: el adaptador (apps/web o la CLI) resuelve el flujo activo y sus dependencias. */
export interface HerramientaOmitida {
  origen: string;
  motivo: string;
}

export type SeleccionFlujo =
  | { kind: "sin_flujo" }
  | { kind: "fallback"; motivo: string; herramientasOmitidas: HerramientaOmitida[] }
  | {
      kind: "flujo";
      slug: string;
      flowVersionId: string;
      version: number;
      flow: FlowDefinition;
      catalog: FlowCatalog;
      tools: ToolRegistry<ContextoTurnoFlujo>;
      llmPara: (agente: AgentDefinition) => LLMPort;
      /** Versiones publicadas de los agentes que usa el flujo, para la trazabilidad del turno. */
      agentes: Array<{ slug: string; version: number }>;
      herramientasOmitidas: HerramientaOmitida[];
      /** Libera recursos del turno (p. ej. conexiones MCP). Siempre se llama al terminar. */
      liberar: () => Promise<void>;
    };

export interface FlujosPort {
  seleccionar(organizationId: string): Promise<SeleccionFlujo>;
}

/* ------------------------------------------------------------------ */
/*  Contexto de los nodos                                             */
/* ------------------------------------------------------------------ */

/** Datos disponibles para las fuentes de contexto de un agente. Los carga el llamador. */
export interface DatosContextoFlujo {
  customerText: string;
  window: unknown[];
  contactName: string | null;
  contactSegment: string | null;
  projectName: string | null;
}

/**
 * Resuelve `{{contexto.<id>}}` para cada fuente declarada por los agentes del flujo. Cada origen
 * toma su dato del turno. Lo que el turno no tiene (p. ej. proyecto sin asignar) queda en null.
 */
export function contextoDeFlujo(agentes: Iterable<AgentDefinition>, datos: DatosContextoFlujo): Record<string, unknown> {
  const contexto: Record<string, unknown> = {};
  for (const agente of agentes) {
    for (const fuente of agente.fuentes) {
      if (fuente.id in contexto) continue;
      switch (fuente.origen) {
        case "mensaje_entrante":
          contexto[fuente.id] = datos.customerText;
          break;
        case "historial":
          contexto[fuente.id] = datos.window;
          break;
        case "contacto":
          contexto[fuente.id] = { nombre: datos.contactName, segmento: datos.contactSegment };
          break;
        case "proyecto":
          contexto[fuente.id] = datos.projectName === null ? null : { nombre: datos.projectName };
          break;
      }
    }
  }
  return contexto;
}

/**
 * Catálogo de un flujo. Solo entran las herramientas de solo lectura: un agente que pida una
 * herramienta de escritura falla la validación del flujo (UNKNOWN_TOOL) y el turno vuelve al E9.
 */
export function catalogoDeLectura(agentes: Iterable<AgentDefinition>, definiciones: Iterable<ToolDefinition>): FlowCatalog {
  const agents = new Map<string, AgentDefinition>();
  for (const agente of agentes) agents.set(agente.id, agente);
  const tools = new Map<string, ToolDefinition>();
  for (const def of definiciones) if (def.readOnly) tools.set(def.id, def);
  return { agents, tools };
}

/* ------------------------------------------------------------------ */
/*  Coste estimado por llamada                                        */
/* ------------------------------------------------------------------ */

/** Envuelve un LLM y registra el coste estimado de cada llamada (aunque falle), como E9. */
class LlmMedido implements LLMPort {
  constructor(
    private readonly interno: LLMPort,
    private readonly pricing: PricingByRole,
    private readonly registrar: (microUsd: bigint) => Promise<void>,
  ) {}

  async generateStructured<T>(args: {
    role: string;
    schema: z.ZodType<T>;
    messages: Array<{ role: string; content: string }>;
  }): Promise<Result<T, { code: string; message: string }>> {
    const resultado = await this.interno.generateStructured(args);
    const precio = this.pricing[args.role as AiRole];
    const entrada = args.messages.map((m) => m.content).join("\n");
    const salida = resultado.ok ? JSON.stringify(resultado.value) : "";
    await this.registrar(precio ? estimateCostMicroUsd(precio, entrada, salida) : BigInt(0));
    return resultado;
  }
}

/* ------------------------------------------------------------------ */
/*  Turno                                                             */
/* ------------------------------------------------------------------ */

/** Reglas del validador determinista para la respuesta del nodo final. Son las de E9. */
export interface ValidacionTurno {
  prohibitedTerms: string[];
  language: string;
  maxTextLength: number;
  allowedDigits: string[];
  internalNotes: string | null;
  staleAfterDays: number;
}

export interface TurnoFlujoInput {
  flow: FlowDefinition;
  catalog: FlowCatalog;
  tools: ToolRegistry<ContextoTurnoFlujo>;
  llmPara: (agente: AgentDefinition) => LLMPort;
  contexto: Record<string, unknown>;
  /** Mensaje del cliente del turno (dato no confiable). */
  texto: string;
  toolContext: ContextoTurnoFlujo;
  clock: Clock;
  timers: TimerPort;
  pricing: PricingByRole;
  /** Registra el coste estimado de cada llamada en el presupuesto de la organización. */
  registrarCoste: (microUsd: bigint) => Promise<void>;
  validacion: ValidacionTurno;
  observador?: FlowObserver | undefined;
}

export interface ResultadoTurnoFlujo {
  /** false si el flujo no terminó con una respuesta utilizable. */
  ok: boolean;
  fallo: { codigo: string; nodoId: string | null; mensaje: string } | null;
  /** Respuesta del nodo final (campo `respuesta`), o null si no hubo. */
  replyText: string | null;
  /** Hallazgos del validador determinista sobre la respuesta. Vacío si no hubo respuesta. */
  hallazgos: Finding[];
  recorrido: string[];
  llamadas: ToolInvocation[];
  costeMicroUsd: bigint;
  nodoFinal: string | null;
}

/** Figuras y SKU de un resultado de herramienta interna (el validador los compara con la respuesta). */
function esResultadoInterno(valor: unknown): valor is { figures: Figure[]; skus: string[] } {
  if (typeof valor !== "object" || valor === null) return false;
  const v = valor as { figures?: unknown; skus?: unknown };
  return Array.isArray(v.figures) && Array.isArray(v.skus);
}

/**
 * Ejecuta el flujo y valida la respuesta del nodo final con el validador determinista de E9. Si el
 * validador bloquea por una afirmación de disponibilidad sin respaldo, el flujo se ejecuta una
 * segunda y última vez con la realimentación (reescritura única, como E9). Un nuevo bloqueo escala
 * en `decisionDeFlujo`. Nunca escribe en base de datos ni envía nada.
 */
export async function ejecutarTurnoFlujo(input: TurnoFlujoInput): Promise<ResultadoTurnoFlujo> {
  let coste = BigInt(0);
  const registrar = async (microUsd: bigint) => {
    coste += microUsd;
    await input.registrarCoste(microUsd);
  };
  const ejecutar = (retroalimentacion: string | undefined): Promise<FlowRunResult> =>
    executeFlow(
      {
        flow: input.flow,
        texto: input.texto,
        contexto: input.contexto,
        ...(retroalimentacion !== undefined ? { retroalimentacion } : {}),
      },
      {
        llmPara: (agente) => new LlmMedido(input.llmPara(agente), input.pricing, registrar),
        tools: input.tools,
        toolContext: input.toolContext,
        catalog: input.catalog,
        clock: input.clock,
        timers: input.timers,
        observador: input.observador,
      },
    );

  let ejecucion = await ejecutar(undefined);
  let evaluacion = evaluarEjecucion(ejecucion, input.validacion);
  if (evaluacion.reescribible) {
    ejecucion = await ejecutar(feedbackFor(evaluacion.hallazgos));
    evaluacion = evaluarEjecucion(ejecucion, input.validacion);
  }

  const llamadas = ejecucion.estado.llamadas;
  if (!ejecucion.ok) {
    return {
      ok: false,
      fallo: { codigo: ejecucion.error.codigo, nodoId: ejecucion.error.nodoId, mensaje: ejecucion.error.mensaje },
      replyText: null,
      hallazgos: [],
      recorrido: ejecucion.recorrido,
      llamadas,
      costeMicroUsd: coste,
      nodoFinal: null,
    };
  }

  if (evaluacion.replyText === null) {
    return {
      ok: false,
      fallo: { codigo: "FLOW_SIN_RESPUESTA", nodoId: ejecucion.nodoFinal, mensaje: `El nodo final no devuelve el campo ${CAMPO_RESPUESTA}` },
      replyText: null,
      hallazgos: [],
      recorrido: ejecucion.recorrido,
      llamadas,
      costeMicroUsd: coste,
      nodoFinal: ejecucion.nodoFinal,
    };
  }

  return {
    ok: true,
    fallo: null,
    replyText: evaluacion.replyText,
    hallazgos: evaluacion.hallazgos,
    recorrido: ejecucion.recorrido,
    llamadas,
    costeMicroUsd: coste,
    nodoFinal: ejecucion.nodoFinal,
  };
}

/**
 * Valida la respuesta del nodo final de una ejecución. `reescribible` solo si hay un bloqueo por
 * UNSUPPORTED_AVAILABILITY: los demás bloqueos siguen escalando sin reescritura.
 */
function evaluarEjecucion(
  ejecucion: FlowRunResult,
  validacion: ValidacionTurno,
): { replyText: string | null; hallazgos: Finding[]; reescribible: boolean } {
  if (!ejecucion.ok) return { replyText: null, hallazgos: [], reescribible: false };
  const texto = ejecucion.respuesta[CAMPO_RESPUESTA];
  if (typeof texto !== "string" || texto.trim() === "") return { replyText: null, hallazgos: [], reescribible: false };

  // El validador compara la respuesta con todas las herramientas del turno, no solo las del último nodo.
  const llamadas = ejecucion.estado.llamadas;
  const resultadosInternos = llamadas.filter((l) => l.ok && esResultadoInterno(l.valor)).map((l) => l.valor as { figures: Figure[]; skus: string[] });
  const hallazgos = validateDeterministic({
    reply: texto,
    toolFigures: resultadosInternos.flatMap((r) => r.figures),
    toolSkus: resultadosInternos.flatMap((r) => r.skus),
    toolValues: llamadas.filter((l) => l.ok).map((l) => l.valor),
    prohibitedTerms: validacion.prohibitedTerms,
    maxTextLength: validacion.maxTextLength,
    allowedDigits: validacion.allowedDigits,
    internalNotes: validacion.internalNotes,
    language: validacion.language,
    staleAfterDays: validacion.staleAfterDays,
  });
  const reescribible = hallazgos.some((f) => f.ruleCode === "UNSUPPORTED_AVAILABILITY" && f.severity === "block");
  return { replyText: texto, hallazgos, reescribible };
}

/**
 * Decisión sobre la respuesta de un flujo. Sin envío automático: todo queda como borrador (E14,
 * riesgos conocidos) salvo que el validador bloquee, en cuyo caso se escala a una persona.
 */
export function decisionDeFlujo(hallazgos: Finding[]): Decision {
  if (hasBlock(hallazgos)) return { kind: "escalate", reasons: ["validator_rejected"] };
  const avisos = hallazgos.filter((f) => f.severity === "warn").map((f) => `warning:${f.ruleCode}`);
  return { kind: "draft", mode: "draft_only", reasons: ["flujo_borrador", ...avisos] };
}
