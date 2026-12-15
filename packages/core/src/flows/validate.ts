import type { AgentDefinition, FlowDefinition, FlowEdge, FlowNode, OutputField, ToolDefinition } from "@agency/contracts";
import { scanTemplate } from "./template";

/** Máximo de nodos por defecto. Se puede subir por configuración; el contrato admite hasta 50. */
export const DEFAULT_MAX_FLOW_NODES = 12;

export const FLOW_ISSUE_CODES = [
  "TOO_MANY_NODES",
  "DUPLICATE_NODE",
  "UNKNOWN_NODE",
  "UNKNOWN_AGENT",
  "NO_FINAL_NODE",
  "MULTIPLE_FINAL_NODES",
  "FINAL_HAS_OUTGOING",
  "DEAD_END",
  "DUPLICATE_EDGE",
  "AMBIGUOUS_ROUTE",
  "CYCLE",
  "UNREACHABLE_NODE",
  "UNKNOWN_FIELD",
  "EDGE_CONDITION_INCOMPATIBLE",
  "UNKNOWN_TOOL",
  "TOOL_NOT_READ_ONLY",
  "TEMPLATE_INVALID",
  "UNKNOWN_SOURCE",
  "TEMPLATE_FORWARD_REFERENCE",
] as const;
export type FlowIssueCode = (typeof FLOW_ISSUE_CODES)[number];

export interface FlowIssue {
  codigo: FlowIssueCode;
  /** Nodo afectado, o null si el problema es del flujo entero. */
  nodo: string | null;
  mensaje: string;
}

/** Catálogo contra el que se comprueban las referencias. Lo carga el llamador; core no lee bases de datos. */
export interface FlowCatalog {
  agents: ReadonlyMap<string, AgentDefinition>;
  tools: ReadonlyMap<string, ToolDefinition>;
}

export interface FlowValidationOptions {
  maxNodes?: number | undefined;
}

/** Comprueba si el operador y el valor de una condición son compatibles con el tipo del campo. */
function conditionProblem(field: OutputField, edge: FlowEdge): string | null {
  const cond = edge.condicion;
  if (!cond) return null;
  const { operador, valor } = cond;
  const noAplica = `El operador ${operador} no aplica al campo ${field.nombre} (${field.tipo})`;

  switch (field.tipo) {
    case "si_no":
      if (operador === "verdadero" || operador === "falso") return null;
      if (operador === "igual" || operador === "distinto") {
        return typeof valor === "boolean" ? null : "igual o distinto sobre sí/no requiere true o false";
      }
      return noAplica;
    case "texto":
      if (operador === "igual" || operador === "distinto") {
        return typeof valor === "string" ? null : "igual o distinto sobre texto requiere una cadena";
      }
      return noAplica;
    case "numero":
      if (operador === "igual" || operador === "distinto") {
        return typeof valor === "number" ? null : "igual o distinto sobre número requiere un número";
      }
      return noAplica;
    case "opciones":
      if (operador === "igual" || operador === "distinto") {
        return typeof valor === "string" && field.opciones.includes(valor)
          ? null
          : "el valor no es una de las opciones del campo";
      }
      if (operador === "pertenece") {
        return Array.isArray(valor) && valor.every((v) => field.opciones.includes(v))
          ? null
          : "pertenece requiere solo opciones del campo";
      }
      return noAplica;
  }
}

/**
 * Valida un flujo contra su catálogo. Devuelve todos los problemas encontrados (no se corta al
 * primero), cada uno con código y nodo. Lista vacía significa flujo válido.
 */
export function validateFlow(flow: FlowDefinition, catalog: FlowCatalog, options: FlowValidationOptions = {}): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const push = (codigo: FlowIssueCode, nodo: string | null, mensaje: string) => issues.push({ codigo, nodo, mensaje });
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_FLOW_NODES;

  if (flow.nodos.length > maxNodes) {
    push("TOO_MANY_NODES", null, `El flujo tiene ${flow.nodos.length} nodos; el máximo es ${maxNodes}`);
  }

  // Nodos: ids únicos, entrada existente, agentes existentes.
  const nodes = new Map<string, FlowNode>();
  for (const node of flow.nodos) {
    if (nodes.has(node.id)) push("DUPLICATE_NODE", node.id, `Nodo duplicado: ${node.id}`);
    else nodes.set(node.id, node);
  }
  if (!nodes.has(flow.entrada)) push("UNKNOWN_NODE", flow.entrada, `La entrada ${flow.entrada} no es un nodo del flujo`);

  const finals = flow.nodos.filter((n) => n.final);
  if (finals.length === 0) push("NO_FINAL_NODE", null, "El flujo no tiene nodo final");
  for (const extra of finals.slice(1)) {
    push("MULTIPLE_FINAL_NODES", extra.id, `Solo puede haber un nodo final; ${extra.id} es otro`);
  }

  const agentOf = new Map<string, AgentDefinition>();
  for (const node of nodes.values()) {
    const agent = catalog.agents.get(node.agenteId);
    if (agent) agentOf.set(node.id, agent);
    else push("UNKNOWN_AGENT", node.id, `El agente ${node.agenteId} no existe`);
  }

  // Aristas: extremos existentes y sin duplicados. Las inválidas no entran en el grafo.
  const edges: FlowEdge[] = [];
  const pairs = new Set<string>();
  for (const edge of flow.aristas) {
    let valid = true;
    if (!nodes.has(edge.desde)) {
      push("UNKNOWN_NODE", edge.desde, `Arista desde el nodo inexistente ${edge.desde}`);
      valid = false;
    }
    if (!nodes.has(edge.hacia)) {
      push("UNKNOWN_NODE", edge.hacia, `Arista hacia el nodo inexistente ${edge.hacia}`);
      valid = false;
    }
    const key = `${edge.desde}>${edge.hacia}`;
    if (pairs.has(key)) push("DUPLICATE_EDGE", edge.desde, `Arista duplicada ${edge.desde} -> ${edge.hacia}`);
    pairs.add(key);
    if (valid) edges.push(edge);
  }

  const outgoing = new Map<string, FlowEdge[]>();
  const incoming = new Map<string, string[]>();
  for (const id of nodes.keys()) {
    outgoing.set(id, []);
    incoming.set(id, []);
  }
  for (const edge of edges) {
    outgoing.get(edge.desde)?.push(edge);
    incoming.get(edge.hacia)?.push(edge.desde);
  }

  // Salidas: el final no tiene aristas; los demás sí; como mucho una arista incondicional.
  for (const node of nodes.values()) {
    const outs = outgoing.get(node.id) ?? [];
    if (node.final && outs.length > 0) push("FINAL_HAS_OUTGOING", node.id, `El nodo final ${node.id} no puede tener salidas`);
    if (!node.final && outs.length === 0) push("DEAD_END", node.id, `El nodo ${node.id} no es final y no tiene salidas`);
    const sinCondicion = outs.filter((e) => !e.condicion).length;
    if (sinCondicion > 1) push("AMBIGUOUS_ROUTE", node.id, `${node.id} tiene más de una arista sin condición`);
  }

  // Ciclos: búsqueda en profundidad con marcas de visita.
  const state = new Map<string, "en_curso" | "terminado">();
  const visit = (id: string) => {
    state.set(id, "en_curso");
    for (const edge of outgoing.get(id) ?? []) {
      const s = state.get(edge.hacia);
      if (s === "en_curso") push("CYCLE", edge.hacia, `Ciclo: ${id} -> ${edge.hacia}`);
      else if (s === undefined) visit(edge.hacia);
    }
    state.set(id, "terminado");
  };
  for (const id of nodes.keys()) if (!state.has(id)) visit(id);

  // Alcanzabilidad desde la entrada.
  const reach = closure(nodes.has(flow.entrada) ? [flow.entrada] : [], (id) => (outgoing.get(id) ?? []).map((e) => e.hacia));
  for (const id of nodes.keys()) {
    if (!reach.has(id)) push("UNREACHABLE_NODE", id, `El nodo ${id} no es alcanzable desde la entrada`);
  }

  // Condiciones: el campo debe existir en la salida del nodo origen y ser compatible.
  for (const edge of edges) {
    if (!edge.condicion) continue;
    const src = agentOf.get(edge.desde);
    if (!src) continue;
    const field = src.salida.find((f) => f.nombre === edge.condicion?.campo);
    if (!field) {
      push("UNKNOWN_FIELD", edge.desde, `El campo ${edge.condicion.campo} no está en la salida de ${src.id}`);
      continue;
    }
    const problem = conditionProblem(field, edge);
    if (problem) push("EDGE_CONDITION_INCOMPATIBLE", edge.desde, `Condición sobre ${field.nombre}: ${problem}`);
  }

  // Agentes: herramientas, plantillas y referencias a nodos anteriores.
  for (const node of nodes.values()) {
    const agent = agentOf.get(node.id);
    if (!agent) continue;

    for (const toolId of agent.herramientas) {
      const tool = catalog.tools.get(toolId);
      if (!tool) push("UNKNOWN_TOOL", node.id, `La herramienta ${toolId} no está en el registro`);
      else if (!tool.readOnly) push("TOOL_NOT_READ_ONLY", node.id, `La herramienta ${toolId} no es de solo lectura`);
    }

    const scan = scanTemplate(agent.instrucciones);
    for (const bad of scan.invalid) push("TEMPLATE_INVALID", node.id, `Marcador no válido en ${node.id}: ${bad}`);

    const ancestors = closure(incoming.get(node.id) ?? [], (id) => incoming.get(id) ?? []);
    for (const ref of scan.refs) {
      if (ref.tipo === "entrada") {
        if (ref.campo !== "texto") push("UNKNOWN_FIELD", node.id, `entrada.${ref.campo} no existe; solo entrada.texto`);
      } else if (ref.tipo === "contexto") {
        if (!agent.fuentes.some((f) => f.id === ref.id)) {
          push("UNKNOWN_SOURCE", node.id, `La fuente de contexto ${ref.id} no está declarada en ${agent.id}`);
        }
      } else {
        const refNode = nodes.get(ref.nodoId);
        if (!refNode) {
          push("UNKNOWN_NODE", node.id, `La plantilla de ${node.id} referencia el nodo inexistente ${ref.nodoId}`);
          continue;
        }
        if (!ancestors.has(ref.nodoId)) {
          push("TEMPLATE_FORWARD_REFERENCE", node.id, `${node.id} solo puede leer nodos anteriores; ${ref.nodoId} no lo es`);
        }
        const refAgent = agentOf.get(ref.nodoId);
        if (refAgent && !refAgent.salida.some((f) => f.nombre === ref.campo)) {
          push("UNKNOWN_FIELD", node.id, `El campo ${ref.campo} no está en la salida de ${refAgent.id}`);
        }
      }
    }
  }

  return issues;
}

/** Conjunto de ids alcanzables desde `starts` siguiendo `next` (incluye los de partida). */
function closure(starts: string[], next: (id: string) => string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...starts];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...next(id));
  }
  return seen;
}
