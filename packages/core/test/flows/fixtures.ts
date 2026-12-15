import { z } from "zod";
import type { AgentDefinition, FlowDefinition, ToolDefinition } from "@agency/contracts";
import { err, ok, type Clock, type LLMPort, type Result } from "../../src";
import type { TimerPort } from "../../src/ai/ports";

/* ------------------------------------------------------------------ */
/*  Agentes, herramientas y flujo de ejemplo                          */
/* ------------------------------------------------------------------ */

export const RECEPCIONISTA: AgentDefinition = {
  id: "recepcionista",
  nombre: "Recepcionista",
  modelo: { conexionId: "conexion-1", rol: "analyzer", nombreModelo: "modelo-de-prueba" },
  instrucciones: "Clasifica el mensaje {{entrada.texto}} con el perfil {{contexto.perfil}}.",
  fuentes: [{ id: "perfil", descripcion: "Datos del contacto", origen: "contacto" }],
  herramientas: [],
  salida: [
    { tipo: "opciones", nombre: "intencion", descripcion: "", requerido: true, opciones: ["pedido", "consulta", "otro"] },
    { tipo: "si_no", nombre: "urgente", descripcion: "", requerido: true },
  ],
  maxPasos: 3,
  timeoutLlamadaMs: 5000,
};

export const RESOLVEDOR: AgentDefinition = {
  id: "resolvedor",
  nombre: "Resolvedor",
  modelo: { conexionId: "conexion-1", rol: "generator", nombreModelo: "modelo-de-prueba" },
  instrucciones: "Resuelve la intención {{nodo.recepcion.salida.intencion}} para: {{entrada.texto}}",
  fuentes: [],
  herramientas: ["interna.catalog_search"],
  salida: [
    { tipo: "numero", nombre: "total", descripcion: "", requerido: true, entero: true, minimo: 0 },
    { tipo: "si_no", nombre: "disponible", descripcion: "", requerido: true },
  ],
  maxPasos: 3,
  timeoutLlamadaMs: 5000,
};

export const REDACTOR: AgentDefinition = {
  id: "redactor",
  nombre: "Redactor",
  modelo: { conexionId: "conexion-1", rol: "generator", nombreModelo: "modelo-de-prueba" },
  instrucciones: "Redacta la respuesta final. Intención: {{nodo.recepcion.salida.intencion}}. Mensaje: {{entrada.texto}}",
  fuentes: [],
  herramientas: [],
  salida: [{ tipo: "texto", nombre: "respuesta", descripcion: "", requerido: true, maxLength: 500 }],
  maxPasos: 1,
  timeoutLlamadaMs: 5000,
};

/**
 * Flujo de ejemplo: recepcionista -> resolvedor -> redactor. Un pedido o una consulta pasa por
 * el resolvedor; "otro" va directo al redactor.
 */
export const FLUJO_EJEMPLO: FlowDefinition = {
  id: "atencion",
  nombre: "Atención",
  entrada: "recepcion",
  nodos: [
    { id: "recepcion", agenteId: "recepcionista", final: false },
    { id: "resolucion", agenteId: "resolvedor", final: false },
    { id: "redaccion", agenteId: "redactor", final: true },
  ],
  aristas: [
    { desde: "recepcion", hacia: "resolucion", condicion: { campo: "intencion", operador: "pertenece", valor: ["pedido", "consulta"] } },
    { desde: "recepcion", hacia: "redaccion", condicion: { campo: "intencion", operador: "igual", valor: "otro" } },
    { desde: "resolucion", hacia: "redaccion" },
  ],
  presupuestoMs: 15_000,
};

export const CATALOGO = {
  agents: new Map<string, AgentDefinition>([
    [RECEPCIONISTA.id, RECEPCIONISTA],
    [RESOLVEDOR.id, RESOLVEDOR],
    [REDACTOR.id, REDACTOR],
  ]),
  tools: new Map<string, ToolDefinition>([
    [
      "interna.catalog_search",
      {
        id: "interna.catalog_search",
        origen: "interna",
        descripcion: "Busca productos",
        inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
        readOnly: true,
        timeoutMs: 1000,
        maxResultBytes: 4096,
      },
    ],
  ]),
};

/* ------------------------------------------------------------------ */
/*  Fakes                                                             */
/* ------------------------------------------------------------------ */

/** Reloj controlable: el tiempo solo avanza cuando la prueba lo pide. */
export class StepClock implements Clock {
  private t: number;
  constructor(start = 0) {
    this.t = start;
  }
  now(): Date {
    return new Date(this.t);
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

/**
 * Temporizador de prueba: un plazo se considera vencido de inmediato si su duración es menor o
 * igual a `fireAtOrBelow`. Así se puede forzar un tiempo agotado sin esperar en tiempo real.
 */
export function fakeTimers(fireAtOrBelow: number): TimerPort {
  return {
    start(ms) {
      const elapsed = ms <= fireAtOrBelow ? Promise.resolve() : new Promise<void>(() => {});
      return { elapsed, cancel: () => undefined };
    },
  };
}

export type ScriptStep =
  | { value: unknown }
  | { error: { code: string; message: string } }
  /** La llamada nunca responde (se fuerza el tiempo agotado con `fakeTimers`). */
  | { hang: true }
  /** Consume `ms` del reloj antes de responder. */
  | { value: unknown; spendMs: number };

/**
 * LLM guionado. Cada llamada consume el siguiente paso; el valor se valida con el esquema que
 * pide el ejecutor, igual que haría el adaptador real.
 */
export class ScriptedLLM implements LLMPort {
  readonly calls: Array<{ role: string; messages: Array<{ role: string; content: string }>; schema: z.ZodType }> = [];
  private readonly script: ScriptStep[];
  private readonly clock: StepClock | null;

  constructor(script: ScriptStep[], clock: StepClock | null = null) {
    this.script = [...script];
    this.clock = clock;
  }

  async generateStructured<T>(args: {
    role: string;
    schema: z.ZodType<T>;
    messages: Array<{ role: string; content: string }>;
  }): Promise<Result<T, { code: string; message: string }>> {
    this.calls.push({ role: args.role, messages: args.messages, schema: args.schema });
    const step = this.script.shift();
    if (!step) return err({ code: "SCRIPT_EMPTY", message: "El guion no tiene más respuestas" });
    if ("hang" in step) return new Promise<never>(() => {});
    if ("error" in step) return err(step.error);
    if ("spendMs" in step && this.clock) this.clock.advance(step.spendMs);
    const parsed = args.schema.safeParse(step.value);
    return parsed.success ? ok(parsed.data) : err({ code: "SCHEMA_MISMATCH", message: parsed.error.message });
  }
}

/** Proveedor de herramientas simulado. Cada `call` responde con la función indicada. */
export function fakeInternalProvider<C>(
  defs: ToolDefinition[],
  handler: (id: string, args: unknown, ctx: C) => Promise<unknown> | unknown,
) {
  return {
    origen: "interna" as const,
    list: () => defs,
    call: async (id: string, args: unknown, ctx: C) => {
      const value = await handler(id, args, ctx);
      return { ok: true as const, value };
    },
  };
}
