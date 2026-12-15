import { describe, expect, it } from "vitest";
import type { AgentDefinition, FlowDefinition, FlowEdge, FlowNode } from "@agency/contracts";
import { DEFAULT_MAX_FLOW_NODES, validateFlow, type FlowIssueCode } from "../src";
import { CATALOGO, FLUJO_EJEMPLO, RECEPCIONISTA, RESOLVEDOR, REDACTOR } from "./flows/fixtures";

function flujo(parte: { nodos?: FlowNode[]; aristas?: FlowEdge[]; entrada?: string }): FlowDefinition {
  return {
    ...FLUJO_EJEMPLO,
    entrada: parte.entrada ?? FLUJO_EJEMPLO.entrada,
    nodos: parte.nodos ?? FLUJO_EJEMPLO.nodos,
    aristas: parte.aristas ?? FLUJO_EJEMPLO.aristas,
  };
}

function codigos(flow: FlowDefinition, catalog = CATALOGO, maxNodes?: number): FlowIssueCode[] {
  return validateFlow(flow, catalog, maxNodes === undefined ? {} : { maxNodes }).map((i) => i.codigo);
}

function agente(base: AgentDefinition, cambios: Partial<AgentDefinition>): AgentDefinition {
  return { ...base, ...cambios };
}

describe("validateFlow: flujo válido", () => {
  it("acepta el flujo de ejemplo recepcionista -> resolvedor -> redactor", () => {
    expect(validateFlow(FLUJO_EJEMPLO, CATALOGO)).toEqual([]);
  });

  it("acepta un flujo lineal de un solo nodo final", () => {
    const lineal: FlowDefinition = {
      ...FLUJO_EJEMPLO,
      nodos: [{ id: "solo", agenteId: "redactor", final: true }],
      aristas: [],
      entrada: "solo",
    };
    const agents = new Map(CATALOGO.agents);
    agents.set("redactor", agente(REDACTOR, { instrucciones: "Responde a {{entrada.texto}}" }));
    expect(validateFlow(lineal, { ...CATALOGO, agents })).toEqual([]);
  });
});

describe("validateFlow: grafo", () => {
  it("rechaza un ciclo", () => {
    const aristas: FlowEdge[] = [
      { desde: "recepcion", hacia: "resolucion" },
      { desde: "resolucion", hacia: "recepcion" },
      { desde: "resolucion", hacia: "redaccion" },
    ];
    expect(codigos(flujo({ aristas }))).toContain("CYCLE");
  });

  it("rechaza un bucle de un nodo sobre sí mismo", () => {
    const aristas: FlowEdge[] = [{ desde: "redaccion", hacia: "redaccion" }];
    const issues = validateFlow(flujo({ aristas }), CATALOGO);
    expect(issues.some((i) => i.codigo === "CYCLE")).toBe(true);
  });

  it("señala los nodos inalcanzables desde la entrada, con su id", () => {
    const nodos: FlowNode[] = [...FLUJO_EJEMPLO.nodos, { id: "huerfano", agenteId: "redactor", final: false }];
    const issues = validateFlow(flujo({ nodos }), CATALOGO);
    expect(issues).toContainEqual(expect.objectContaining({ codigo: "UNREACHABLE_NODE", nodo: "huerfano" }));
    // Un nodo sin salidas que no es final también es un callejón sin salida.
    expect(issues).toContainEqual(expect.objectContaining({ codigo: "DEAD_END", nodo: "huerfano" }));
  });

  it("rechaza un flujo sin nodo final", () => {
    const nodos = FLUJO_EJEMPLO.nodos.map((n) => ({ ...n, final: false }));
    expect(codigos(flujo({ nodos }))).toContain("NO_FINAL_NODE");
  });

  it("rechaza más de un nodo final", () => {
    const nodos = FLUJO_EJEMPLO.nodos.map((n) => ({ ...n, final: true }));
    expect(codigos(flujo({ nodos }))).toContain("MULTIPLE_FINAL_NODES");
  });

  it("rechaza aristas de salida desde el nodo final", () => {
    const aristas = [...FLUJO_EJEMPLO.aristas, { desde: "redaccion", hacia: "resolucion" }];
    const issues = validateFlow(flujo({ aristas }), CATALOGO);
    expect(issues).toContainEqual(expect.objectContaining({ codigo: "FINAL_HAS_OUTGOING", nodo: "redaccion" }));
  });

  it("rechaza un nodo no final sin salidas", () => {
    const aristas = FLUJO_EJEMPLO.aristas.filter((a) => a.desde !== "resolucion");
    const issues = validateFlow(flujo({ aristas }), CATALOGO);
    expect(issues).toContainEqual(expect.objectContaining({ codigo: "DEAD_END", nodo: "resolucion" }));
  });

  it("rechaza dos aristas sin condición desde el mismo nodo", () => {
    const aristas: FlowEdge[] = [
      { desde: "recepcion", hacia: "resolucion" },
      { desde: "recepcion", hacia: "redaccion" },
      { desde: "resolucion", hacia: "redaccion" },
    ];
    expect(codigos(flujo({ aristas }))).toContain("AMBIGUOUS_ROUTE");
  });

  it("rechaza aristas duplicadas", () => {
    const aristas = [...FLUJO_EJEMPLO.aristas, { desde: "resolucion", hacia: "redaccion" }];
    expect(codigos(flujo({ aristas }))).toContain("DUPLICATE_EDGE");
  });

  it("rechaza aristas hacia o desde nodos inexistentes", () => {
    const aristas = [...FLUJO_EJEMPLO.aristas, { desde: "resolucion", hacia: "fantasma" }];
    const issues = validateFlow(flujo({ aristas }), CATALOGO);
    expect(issues).toContainEqual(expect.objectContaining({ codigo: "UNKNOWN_NODE", nodo: "fantasma" }));
  });

  it("rechaza una entrada que no es un nodo", () => {
    expect(codigos(flujo({ entrada: "no-existe" }))).toContain("UNKNOWN_NODE");
  });

  it("rechaza ids de nodo duplicados", () => {
    const nodos = [...FLUJO_EJEMPLO.nodos, { id: "recepcion", agenteId: "recepcionista", final: false }];
    expect(codigos(flujo({ nodos }))).toContain("DUPLICATE_NODE");
  });
});

describe("validateFlow: límite de nodos", () => {
  it("el límite por defecto es 12", () => {
    expect(DEFAULT_MAX_FLOW_NODES).toBe(12);
  });

  it("rechaza más nodos que el límite por defecto", () => {
    const nodos: FlowNode[] = [];
    const aristas: FlowEdge[] = [];
    for (let i = 0; i < 13; i += 1) {
      nodos.push({ id: `n${i}`, agenteId: "redactor", final: i === 12 });
      if (i > 0) aristas.push({ desde: `n${i - 1}`, hacia: `n${i}` });
    }
    const flow = { ...FLUJO_EJEMPLO, entrada: "n0", nodos, aristas };
    expect(codigos(flow)).toContain("TOO_MANY_NODES");
    expect(codigos(flow, CATALOGO, 13)).not.toContain("TOO_MANY_NODES");
  });

  it("acepta exactamente el límite configurado", () => {
    const nodos = FLUJO_EJEMPLO.nodos;
    expect(codigos(flujo({ nodos }), CATALOGO, 3)).not.toContain("TOO_MANY_NODES");
    expect(codigos(flujo({ nodos }), CATALOGO, 2)).toContain("TOO_MANY_NODES");
  });
});

describe("validateFlow: referencias a agentes y herramientas", () => {
  it("rechaza un nodo que apunta a un agente inexistente", () => {
    const nodos = FLUJO_EJEMPLO.nodos.map((n) => (n.id === "resolucion" ? { ...n, agenteId: "fantasma" } : n));
    const issues = validateFlow(flujo({ nodos }), CATALOGO);
    expect(issues).toContainEqual(expect.objectContaining({ codigo: "UNKNOWN_AGENT", nodo: "resolucion" }));
  });

  it("rechaza un agente que usa una herramienta inexistente", () => {
    const agents = new Map(CATALOGO.agents);
    agents.set("resolvedor", agente(RESOLVEDOR, { herramientas: ["base_datos.no_existe"] }));
    const issues = validateFlow(FLUJO_EJEMPLO, { ...CATALOGO, agents });
    expect(issues).toContainEqual(expect.objectContaining({ codigo: "UNKNOWN_TOOL", nodo: "resolucion" }));
  });

  it("rechaza herramientas que no son de solo lectura", () => {
    const tools = new Map(CATALOGO.tools);
    const def = tools.get("interna.catalog_search");
    if (!def) throw new Error("fixture");
    tools.set("interna.catalog_search", { ...def, readOnly: false });
    expect(codigos(FLUJO_EJEMPLO, { ...CATALOGO, tools })).toContain("TOOL_NOT_READ_ONLY");
  });
});

describe("validateFlow: condiciones", () => {
  it("rechaza una condición sobre un campo no declarado", () => {
    const aristas = FLUJO_EJEMPLO.aristas.map((a) =>
      a.desde === "recepcion" && a.hacia === "redaccion"
        ? { ...a, condicion: { campo: "prioridad", operador: "igual" as const, valor: "alta" } }
        : a,
    );
    const issues = validateFlow(flujo({ aristas }), CATALOGO);
    expect(issues).toContainEqual(expect.objectContaining({ codigo: "UNKNOWN_FIELD", nodo: "recepcion" }));
  });

  it("rechaza un valor que no es una de las opciones del campo", () => {
    const aristas = FLUJO_EJEMPLO.aristas.map((a) =>
      a.hacia === "redaccion" && a.desde === "recepcion"
        ? { ...a, condicion: { campo: "intencion", operador: "igual" as const, valor: "reclamacion" } }
        : a,
    );
    expect(codigos(flujo({ aristas }))).toContain("EDGE_CONDITION_INCOMPATIBLE");
  });

  it("rechaza verdadero o falso sobre un campo que no es sí/no", () => {
    const aristas = FLUJO_EJEMPLO.aristas.map((a) =>
      a.hacia === "redaccion" && a.desde === "recepcion"
        ? { ...a, condicion: { campo: "intencion", operador: "verdadero" as const } }
        : a,
    );
    expect(codigos(flujo({ aristas }))).toContain("EDGE_CONDITION_INCOMPATIBLE");
  });

  it("rechaza pertenece sobre un número", () => {
    const aristas = FLUJO_EJEMPLO.aristas.map((a) =>
      a.desde === "resolucion"
        ? { ...a, hacia: "redaccion", condicion: { campo: "total", operador: "pertenece" as const, valor: ["1"] } }
        : a,
    );
    const agents = new Map(CATALOGO.agents);
    agents.set("resolvedor", agente(RESOLVEDOR, { herramientas: [] }));
    expect(codigos(flujo({ aristas }), { ...CATALOGO, agents })).toContain("EDGE_CONDITION_INCOMPATIBLE");
  });

  it("acepta igual sobre sí/no con booleano y verdadero sobre sí/no", () => {
    const aristas: FlowEdge[] = [
      { desde: "recepcion", hacia: "resolucion", condicion: { campo: "urgente", operador: "verdadero" } },
      { desde: "recepcion", hacia: "redaccion", condicion: { campo: "urgente", operador: "igual", valor: false } },
      { desde: "resolucion", hacia: "redaccion" },
    ];
    expect(validateFlow(flujo({ aristas }), CATALOGO)).toEqual([]);
  });
});

describe("validateFlow: plantillas", () => {
  it("rechaza una referencia a un nodo que no es anterior", () => {
    const agents = new Map(CATALOGO.agents);
    agents.set(
      "recepcionista",
      agente(RECEPCIONISTA, { instrucciones: "Mira {{nodo.redaccion.salida.respuesta}}" }),
    );
    const issues = validateFlow(FLUJO_EJEMPLO, { ...CATALOGO, agents });
    expect(issues.map((i) => i.codigo)).toContain("TEMPLATE_FORWARD_REFERENCE");
  });

  it("rechaza una referencia a un nodo inexistente", () => {
    const agents = new Map(CATALOGO.agents);
    agents.set("redactor", agente(REDACTOR, { instrucciones: "Usa {{nodo.fantasma.salida.x}}" }));
    expect(codigos(FLUJO_EJEMPLO, { ...CATALOGO, agents })).toContain("UNKNOWN_NODE");
  });

  it("rechaza un campo que no existe en la salida del nodo referenciado", () => {
    const agents = new Map(CATALOGO.agents);
    agents.set("redactor", agente(REDACTOR, { instrucciones: "Usa {{nodo.resolucion.salida.precio}}" }));
    expect(codigos(FLUJO_EJEMPLO, { ...CATALOGO, agents })).toContain("UNKNOWN_FIELD");
  });

  it("acepta una referencia válida a un nodo anterior", () => {
    const agents = new Map(CATALOGO.agents);
    agents.set("redactor", agente(REDACTOR, { instrucciones: "Total: {{nodo.resolucion.salida.total}}" }));
    expect(validateFlow(FLUJO_EJEMPLO, { ...CATALOGO, agents })).toEqual([]);
  });

  it("rechaza una fuente de contexto no declarada", () => {
    const agents = new Map(CATALOGO.agents);
    agents.set("redactor", agente(REDACTOR, { instrucciones: "Datos: {{contexto.pedido}}" }));
    expect(codigos(FLUJO_EJEMPLO, { ...CATALOGO, agents })).toContain("UNKNOWN_SOURCE");
  });

  it("rechaza marcadores mal formados o llaves sin cerrar", () => {
    const agents = new Map(CATALOGO.agents);
    agents.set("redactor", agente(REDACTOR, { instrucciones: "Hola {{entrada.texto" }));
    expect(codigos(FLUJO_EJEMPLO, { ...CATALOGO, agents })).toContain("TEMPLATE_INVALID");
    agents.set("redactor", agente(REDACTOR, { instrucciones: "Hola {{tabla.x.y}}" }));
    expect(codigos(FLUJO_EJEMPLO, { ...CATALOGO, agents })).toContain("TEMPLATE_INVALID");
  });
});

describe("validateFlow: informe", () => {
  it("devuelve todos los problemas con código y nodo, sin cortar al primero", () => {
    const nodos = FLUJO_EJEMPLO.nodos.map((n) => ({ ...n, final: false }));
    const aristas: FlowEdge[] = [{ desde: "recepcion", hacia: "fantasma" }];
    const issues = validateFlow(flujo({ nodos, aristas }), CATALOGO);
    expect(issues.length).toBeGreaterThan(2);
    for (const issue of issues) {
      expect(issue.codigo).toBeTruthy();
      expect(issue.mensaje.length).toBeGreaterThan(0);
    }
    expect(issues.map((i) => i.codigo)).toEqual(expect.arrayContaining(["NO_FINAL_NODE", "UNKNOWN_NODE"]));
  });
});
