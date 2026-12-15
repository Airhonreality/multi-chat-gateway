import { describe, expect, it } from "vitest";
import { AgentDefinition, EdgeCondition, FlowDefinition, ToolDefinition } from "../src";

const salidaBase = [
  { tipo: "si_no", nombre: "urgente", descripcion: "", requerido: true },
  { tipo: "opciones", nombre: "intencion", descripcion: "", requerido: true, opciones: ["pedido", "consulta"] },
];

const agenteBase = {
  id: "recepcionista",
  nombre: "Recepcionista",
  modelo: { conexionId: "openrouter-1", rol: "generator", nombreModelo: "modelo-de-prueba" },
  instrucciones: "Clasifica el mensaje: {{entrada.texto}}",
  fuentes: [{ id: "perfil", descripcion: "Datos del contacto", origen: "contacto" }],
  herramientas: ["interna.catalog_search"],
  salida: salidaBase,
  maxPasos: 3,
  timeoutLlamadaMs: 8000,
};

const herramientaBase = {
  id: "interna.catalog_search",
  origen: "interna",
  descripcion: "Busca productos",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string", minLength: 1, maxLength: 120 } },
    required: ["query"],
    additionalProperties: false,
  },
  readOnly: true,
  timeoutMs: 3000,
  maxResultBytes: 65536,
};

describe("contratos de agentes: AgentDefinition", () => {
  it("acepta un agente válido", () => {
    expect(AgentDefinition.safeParse(agenteBase).success).toBe(true);
  });

  it("limita los pasos de herramienta a 1..6", () => {
    expect(AgentDefinition.safeParse({ ...agenteBase, maxPasos: 0 }).success).toBe(false);
    expect(AgentDefinition.safeParse({ ...agenteBase, maxPasos: 7 }).success).toBe(false);
    expect(AgentDefinition.safeParse({ ...agenteBase, maxPasos: 6 }).success).toBe(true);
  });

  it("rechaza nombres de campo de salida duplicados", () => {
    const duplicado = [...salidaBase, { ...salidaBase[0] }];
    expect(AgentDefinition.safeParse({ ...agenteBase, salida: duplicado }).success).toBe(false);
  });

  it("rechaza ids de herramienta que no siguen origen.nombre", () => {
    expect(AgentDefinition.safeParse({ ...agenteBase, herramientas: ["catalog_search"] }).success).toBe(false);
    expect(AgentDefinition.safeParse({ ...agenteBase, herramientas: ["desconocido.x"] }).success).toBe(false);
  });

  it("exige opciones en los campos de tipo opciones", () => {
    const salida = [{ tipo: "opciones", nombre: "intencion", descripcion: "", requerido: true, opciones: ["solo"] }];
    expect(AgentDefinition.safeParse({ ...agenteBase, salida }).success).toBe(false);
  });

  it("descarta cualquier clave de proveedor no declarada en la definición", () => {
    const conClave = { ...agenteBase, modelo: { ...agenteBase.modelo, apiKey: "sk-no-permitida" } };
    expect(AgentDefinition.safeParse(conClave).success).toBe(true);
    // zod ignora claves desconocidas: el contrato no las conserva.
    const parsed = AgentDefinition.parse(conClave) as Record<string, unknown>;
    expect(JSON.stringify(parsed)).not.toContain("sk-no-permitida");
  });
});

describe("contratos de agentes: ToolDefinition", () => {
  it("acepta una herramienta interna válida", () => {
    expect(ToolDefinition.safeParse(herramientaBase).success).toBe(true);
  });

  it("exige que el id empiece por el origen", () => {
    expect(ToolDefinition.safeParse({ ...herramientaBase, origen: "mcp" }).success).toBe(false);
  });

  it("exige un esquema de entrada de tipo objeto", () => {
    expect(ToolDefinition.safeParse({ ...herramientaBase, inputSchema: { type: "string" } }).success).toBe(false);
  });

  it("rechaza palabras clave de JSON Schema fuera del subconjunto", () => {
    const esquema = { type: "object", properties: {}, $ref: "#/x" };
    expect(ToolDefinition.safeParse({ ...herramientaBase, inputSchema: esquema }).success).toBe(false);
  });

  it("acota el tiempo y el tamaño del resultado", () => {
    expect(ToolDefinition.safeParse({ ...herramientaBase, timeoutMs: 60_000 }).success).toBe(false);
    expect(ToolDefinition.safeParse({ ...herramientaBase, maxResultBytes: 10_000_000 }).success).toBe(false);
  });
});

describe("contratos de agentes: EdgeCondition y FlowDefinition", () => {
  it("exige valor en igual y distinto, y lista en pertenece", () => {
    expect(EdgeCondition.safeParse({ campo: "urgente", operador: "igual" }).success).toBe(false);
    expect(EdgeCondition.safeParse({ campo: "intencion", operador: "pertenece", valor: "pedido" }).success).toBe(false);
    expect(EdgeCondition.safeParse({ campo: "intencion", operador: "pertenece", valor: ["pedido"] }).success).toBe(true);
  });

  it("no admite valor en verdadero y falso", () => {
    expect(EdgeCondition.safeParse({ campo: "urgente", operador: "verdadero" }).success).toBe(true);
    expect(EdgeCondition.safeParse({ campo: "urgente", operador: "falso", valor: true }).success).toBe(false);
  });

  it("acepta un flujo de ejemplo bien formado y limita el presupuesto", () => {
    const flujo = {
      id: "atencion",
      nombre: "Atención",
      entrada: "recepcion",
      nodos: [
        { id: "recepcion", agenteId: "recepcionista" },
        { id: "redaccion", agenteId: "redactor", final: true },
      ],
      aristas: [{ desde: "recepcion", hacia: "redaccion", condicion: { campo: "urgente", operador: "falso" } }],
      presupuestoMs: 15_000,
    };
    expect(FlowDefinition.safeParse(flujo).success).toBe(true);
    expect(FlowDefinition.safeParse({ ...flujo, presupuestoMs: 500 }).success).toBe(false);
  });
});
