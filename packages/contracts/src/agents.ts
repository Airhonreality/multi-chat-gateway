import { z } from "zod";
import { AiRole } from "./schemas";

/*
 * Contratos del motor de agentes en grafo (docs/decisions/e14-agentes-mcp.md).
 * Solo definiciones: validación de forma. Las reglas de grafo viven en core (flows/validate.ts).
 */

/* ------------------------------------------------------------------ */
/*  Identificadores                                                   */
/* ------------------------------------------------------------------ */

/** Id estable de un elemento de configuración: minúsculas, dígitos y guion bajo. */
export const Slug = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, "Usa minúsculas, dígitos y guion bajo, y empieza por letra");
export type Slug = z.infer<typeof Slug>;

/* ------------------------------------------------------------------ */
/*  Herramientas                                                      */
/* ------------------------------------------------------------------ */

export const ToolOrigin = z.enum(["interna", "base_datos", "mcp", "http"]);
export type ToolOrigin = z.infer<typeof ToolOrigin>;

/**
 * Id de herramienta con forma `origen.nombre`; las de origen `mcp` usan `mcp.<servidor>.<nombre>`
 * (el servidor delimita el espacio de nombres). Las de origen `base_datos` son `base_datos.<tabla>.buscar`
 * (una herramienta de búsqueda por tabla de la lista blanca; no hay SQL libre). El origen debe coincidir
 * con `ToolDefinition.origen`.
 */
export const ToolId = z
  .string()
  .regex(
    /^((interna|http)\.[a-z][a-z0-9_]{0,63}|base_datos\.[a-z][a-z0-9_]{0,39}\.buscar|mcp\.[a-z][a-z0-9_]{0,31}\.[a-z][a-z0-9_]{0,63})$/,
    "Formato origen.nombre (mcp: servidor.nombre; base_datos: tabla.buscar)",
  );
export type ToolId = z.infer<typeof ToolId>;

/**
 * Subconjunto de JSON Schema que aceptan las herramientas. El validador de core implementa
 * exactamente estas palabras clave; cualquier otra se rechaza al registrar la herramienta.
 */
export interface JsonSchemaNode {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  properties?: Record<string, JsonSchemaNode> | undefined;
  required?: string[] | undefined;
  additionalProperties?: boolean | undefined;
  items?: JsonSchemaNode | undefined;
  enum?: Array<string | number | boolean> | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
  minimum?: number | undefined;
  maximum?: number | undefined;
  exclusiveMinimum?: number | undefined;
  minItems?: number | undefined;
  maxItems?: number | undefined;
}

export const JsonSchemaNode: z.ZodType<JsonSchemaNode> = z.lazy(() =>
  z.strictObject({
    type: z.enum(["string", "number", "integer", "boolean", "array", "object"]),
    properties: z.record(z.string(), JsonSchemaNode).optional(),
    required: z.array(z.string()).optional(),
    additionalProperties: z.boolean().optional(),
    items: JsonSchemaNode.optional(),
    enum: z.array(z.union([z.string(), z.number(), z.boolean()])).min(1).optional(),
    minLength: z.number().int().nonnegative().optional(),
    maxLength: z.number().int().nonnegative().optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    exclusiveMinimum: z.number().optional(),
    minItems: z.number().int().nonnegative().optional(),
    maxItems: z.number().int().nonnegative().optional(),
  }),
);

export const ToolDefinition = z
  .object({
    id: ToolId,
    origen: ToolOrigin,
    descripcion: z.string().min(1).max(300),
    inputSchema: JsonSchemaNode.refine((s) => s.type === "object", "La raíz del esquema debe ser de tipo object"),
    readOnly: z.boolean(),
    timeoutMs: z.number().int().min(100).max(30_000),
    maxResultBytes: z.number().int().min(256).max(1_000_000),
  })
  .superRefine((tool, ctx) => {
    if (!tool.id.startsWith(`${tool.origen}.`)) {
      ctx.addIssue({ code: "custom", path: ["id"], message: "El id debe empezar por el origen de la herramienta" });
    }
  });
export type ToolDefinition = z.infer<typeof ToolDefinition>;

/* ------------------------------------------------------------------ */
/*  Agentes                                                           */
/* ------------------------------------------------------------------ */

const FieldBase = {
  nombre: Slug,
  descripcion: z.string().max(200).default(""),
  requerido: z.boolean(),
};

/**
 * Campo del esquema de salida de un agente. Genera el esquema estructurado que recibe el LLM
 * (core lo construye con Zod) y es el origen de las condiciones de las aristas.
 */
export const OutputField = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("texto"), ...FieldBase, maxLength: z.number().int().min(1).max(4000).optional() }),
  z.object({
    tipo: z.literal("numero"),
    ...FieldBase,
    entero: z.boolean(),
    minimo: z.number().optional(),
    maximo: z.number().optional(),
  }),
  z.object({ tipo: z.literal("si_no"), ...FieldBase }),
  z.object({
    tipo: z.literal("opciones"),
    ...FieldBase,
    opciones: z.array(z.string().min(1).max(80)).min(2).max(20),
  }),
]);
export type OutputField = z.infer<typeof OutputField>;

/** Fuente de contexto declarada: lo que el agente puede citar con `{{contexto.<id>}}`. */
export const ContextSource = z.object({
  id: Slug,
  descripcion: z.string().min(1).max(200),
  origen: z.enum(["mensaje_entrante", "historial", "proyecto", "contacto"]),
});
export type ContextSource = z.infer<typeof ContextSource>;

export const AgentDefinition = z
  .object({
    id: Slug,
    nombre: z.string().min(1).max(120),
    modelo: z.object({
      /** Conexión del proveedor (clave guardada en ajustes). Nunca un valor de clave. */
      conexionId: z.string().min(1).max(80),
      /** Rol del modelo: decide la tarifa y el presupuesto (mismo catálogo que AiRole). */
      rol: AiRole,
      /** Nombre tal como lo devuelve el proveedor. No se fija en código. */
      nombreModelo: z.string().min(1).max(200),
    }),
    /** Plantilla con `{{entrada.texto}}`, `{{contexto.<id>}}` y `{{nodo.<id>.salida.<campo>}}`. */
    instrucciones: z.string().min(1).max(8000),
    fuentes: z.array(ContextSource).max(10),
    /** Ids de herramientas del registro. Solo se pueden llamar las listadas aquí. */
    herramientas: z.array(ToolId).max(20),
    salida: z.array(OutputField).min(1).max(20),
    maxPasos: z.number().int().min(1).max(6),
    timeoutLlamadaMs: z.number().int().min(1000).max(60_000),
  })
  .superRefine((agent, ctx) => {
    const dup = (names: string[], path: string) => {
      const seen = new Set<string>();
      names.forEach((n, i) => {
        if (seen.has(n)) ctx.addIssue({ code: "custom", path: [path, i], message: `Duplicado: ${n}` });
        seen.add(n);
      });
    };
    dup(
      agent.salida.map((f) => f.nombre),
      "salida",
    );
    dup(
      agent.fuentes.map((f) => f.id),
      "fuentes",
    );
    dup(agent.herramientas, "herramientas");
  });
export type AgentDefinition = z.infer<typeof AgentDefinition>;

/* ------------------------------------------------------------------ */
/*  Flujos                                                            */
/* ------------------------------------------------------------------ */

export const ConditionOperator = z.enum(["igual", "distinto", "pertenece", "verdadero", "falso"]);
export type ConditionOperator = z.infer<typeof ConditionOperator>;

/**
 * Condición determinista sobre un campo de la salida del nodo origen. Ningún LLM decide el ruteo.
 * La compatibilidad entre operador, tipo del campo y `valor` la comprueba core (flows/validate.ts).
 */
export const EdgeCondition = z
  .object({
    campo: Slug,
    operador: ConditionOperator,
    valor: z.union([z.string(), z.number(), z.boolean(), z.array(z.string()).min(1)]).optional(),
  })
  .superRefine((c, ctx) => {
    const esLista = Array.isArray(c.valor);
    if (c.operador === "verdadero" || c.operador === "falso") {
      if (c.valor !== undefined) ctx.addIssue({ code: "custom", path: ["valor"], message: "Este operador no admite valor" });
    } else if (c.operador === "pertenece") {
      if (!esLista) ctx.addIssue({ code: "custom", path: ["valor"], message: "pertenece requiere una lista de valores" });
    } else if (c.valor === undefined || esLista) {
      ctx.addIssue({ code: "custom", path: ["valor"], message: "Este operador requiere un valor escalar" });
    }
  });
export type EdgeCondition = z.infer<typeof EdgeCondition>;

export const FlowNode = z.object({
  id: Slug,
  agenteId: Slug,
  /** Exactamente un nodo final: su salida es la respuesta que pasa al validador. */
  final: z.boolean().default(false),
});
export type FlowNode = z.infer<typeof FlowNode>;

export const FlowEdge = z.object({
  desde: Slug,
  hacia: Slug,
  condicion: EdgeCondition.optional(),
});
export type FlowEdge = z.infer<typeof FlowEdge>;

export const FlowDefinition = z.object({
  id: Slug,
  nombre: z.string().min(1).max(120),
  entrada: Slug,
  nodos: z.array(FlowNode).min(1).max(50),
  aristas: z.array(FlowEdge).max(200),
  /** Presupuesto de tiempo del turno completo. Lo fija el flujo, no el código. */
  presupuestoMs: z.number().int().min(1000).max(120_000),
});
export type FlowDefinition = z.infer<typeof FlowDefinition>;
