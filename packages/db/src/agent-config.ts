import { createHash } from "node:crypto";
import { z } from "zod";
import { AgentDefinition, FlowDefinition, JsonSchemaNode, Slug, ToolId, type ToolOrigin } from "@agency/contracts";

/*
 * Validación de configuración de agentes, flujos y fuentes de herramientas antes de escribir en base
 * de datos (docs/decisions/e14-agentes-mcp.md, secciones 5, 6 y 7). Un valor que no cumple el
 * contrato no llega a la tabla: se lanza ConfigValidationError con la lista de problemas.
 */

/** Error de validación de configuración. `problemas` lista cada motivo en español, con su ruta. */
export class ConfigValidationError extends Error {
  readonly problemas: string[];

  constructor(contexto: string, problemas: string[]) {
    super(`${contexto}: ${problemas.join("; ")}`);
    this.name = "ConfigValidationError";
    this.problemas = problemas;
  }
}

/** Convierte un ZodError en líneas "ruta: mensaje" legibles. */
function issuesOf(error: z.ZodError): string[] {
  return error.issues.map((i) => {
    const ruta = i.path.length > 0 ? i.path.map(String).join(".") : "(raíz)";
    return `${ruta}: ${i.message}`;
  });
}

/* ------------------------------------------------------------------ */
/*  Hash de contenido: determinista, con claves ordenadas              */
/* ------------------------------------------------------------------ */

/** Serialización JSON con claves ordenadas, para que el mismo contenido dé siempre el mismo hash. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(",")}]`;
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`);
  return `{${entries.join(",")}}`;
}

/** SHA-256 en hexadecimal del contenido canónico. */
export function contentHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

/* ------------------------------------------------------------------ */
/*  Agentes y flujos                                                   */
/* ------------------------------------------------------------------ */

/** Valida una definición de agente (AgentDefinition de contracts). Devuelve la forma parseada. */
export function parseAgentConfig(input: unknown): AgentDefinition {
  const result = AgentDefinition.safeParse(input);
  if (!result.success) throw new ConfigValidationError("Configuración de agente inválida", issuesOf(result.error));
  return result.data;
}

/** Valida un grafo de flujo (FlowDefinition de contracts). Las reglas semánticas están en core. */
export function parseFlowGraph(input: unknown): FlowDefinition {
  const result = FlowDefinition.safeParse(input);
  if (!result.success) throw new ConfigValidationError("Grafo de flujo inválido", issuesOf(result.error));
  return result.data;
}

/* ------------------------------------------------------------------ */
/*  Fuentes de herramientas                                           */
/* ------------------------------------------------------------------ */

export const TOOL_SOURCE_KINDS = ["mcp", "base_datos", "http"] as const;
export type ToolSourceKind = (typeof TOOL_SOURCE_KINDS)[number];

/** Origen de las herramientas que produce cada tipo de fuente (ToolId es origen.nombre). */
export const ORIGIN_OF_KIND: Record<ToolSourceKind, ToolOrigin> = {
  mcp: "mcp",
  base_datos: "base_datos",
  http: "http",
};

/** Nombre de un secreto en la tabla `secrets`: letras, dígitos, guion bajo, punto o guion. */
const SecretName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/, "Nombre de secreto no válido");

/** Referencia a un secreto por nombre. Nunca contiene el valor. */
export const SecretRef = z.strictObject({
  campo: Slug,
  secreto: SecretName,
});
export type SecretRef = z.infer<typeof SecretRef>;

export const SecretRefs = z
  .array(SecretRef)
  .max(20)
  .superRefine((refs, ctx) => {
    const campos = new Set<string>();
    refs.forEach((r, i) => {
      if (campos.has(r.campo)) ctx.addIssue({ code: "custom", path: [i, "campo"], message: `Campo de secreto duplicado: ${r.campo}` });
      campos.add(r.campo);
    });
  });

/** Claves que indican un valor sensible: deben ir a `secret_refs`, no a `config`. */
const SECRET_KEY =
  /secret|password|passwd|contrase|clave|api[_-]?key|apikey|token|authorization|cookie|credential|cadena|connection|conexion|dsn/i;

/** Valores con aspecto de credencial: cabeceras de autenticación, claves con prefijo, URLs con usuario:clave. */
const SECRET_VALUE_PATTERNS: Array<{ re: RegExp; motivo: string }> = [
  { re: /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/i, motivo: "cabecera de autenticación" },
  { re: /\b(sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/, motivo: "clave con prefijo de proveedor" },
  { re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s@/]+@/i, motivo: "URL con usuario y contraseña" },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, motivo: "clave privada" },
  { re: /\bAKIA[0-9A-Z]{16}\b/, motivo: "clave de acceso con prefijo AKIA" },
];

const MAX_CONFIG_BYTES = 32_000;
const MAX_CONFIG_DEPTH = 8;

/**
 * Busca secretos en la configuración de una fuente. Es una defensa en profundidad: el diseño ya
 * separa los valores (tabla `secrets`, cifrada) de la configuración. Devuelve los problemas por ruta.
 */
export function findSecretsInConfig(value: unknown, path: string[] = [], depth = 0): string[] {
  if (depth > MAX_CONFIG_DEPTH) return [`${pathLabel(path)}: demasiado anidado`];
  if (typeof value === "string") {
    const hit = SECRET_VALUE_PATTERNS.find((p) => p.re.test(value));
    return hit ? [`${pathLabel(path)}: parece ${hit.motivo}; guárdalo como secreto y referencíalo en secret_refs`] : [];
  }
  if (Array.isArray(value)) return value.flatMap((v, i) => findSecretsInConfig(v, [...path, String(i)], depth + 1));
  if (value !== null && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => {
      const here = [...path, k];
      const keyProblem = SECRET_KEY.test(k)
        ? [`${pathLabel(here)}: la clave sugiere un secreto; usa secret_refs en lugar de config`]
        : [];
      return [...keyProblem, ...findSecretsInConfig(v, here, depth + 1)];
    });
  }
  return [];
}

function pathLabel(path: string[]): string {
  return path.length > 0 ? path.join(".") : "(raíz)";
}

/** Configuración de una fuente: objeto JSON acotado y sin valores de secretos. */
export function parseToolSourceConfig(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new ConfigValidationError("Configuración de fuente inválida", ["(raíz): debe ser un objeto"]);
  }
  const bytes = Buffer.byteLength(JSON.stringify(input), "utf8");
  if (bytes > MAX_CONFIG_BYTES) {
    throw new ConfigValidationError("Configuración de fuente inválida", [`(raíz): supera ${MAX_CONFIG_BYTES} bytes`]);
  }
  const secretProblems = findSecretsInConfig(input);
  if (secretProblems.length > 0) throw new ConfigValidationError("Configuración de fuente con secretos", secretProblems);
  return input as Record<string, unknown>;
}

/** Referencias a secretos: validación de forma y campos sin repetir. */
export function parseSecretRefs(input: unknown): SecretRef[] {
  const result = SecretRefs.safeParse(input ?? []);
  if (!result.success) throw new ConfigValidationError("Referencias a secretos inválidas", issuesOf(result.error));
  return result.data;
}

/** Definición de herramienta tal como se guarda en tool_defs (sin metadatos de ejecución). */
export const ToolDefInput = z.object({
  toolId: ToolId,
  inputSchema: JsonSchemaNode.refine((s) => s.type === "object", "La raíz del esquema debe ser de tipo object"),
  readOnly: z.boolean(),
  enabled: z.boolean().default(true),
});
export type ToolDefInput = z.infer<typeof ToolDefInput>;

/**
 * Valida las herramientas de una fuente: forma de cada una, origen acorde al tipo de fuente
 * (ToolId `mcp.x` solo en fuentes MCP) y ids sin repetir dentro de la lista.
 */
export function parseToolDefs(kind: ToolSourceKind, input: unknown[]): ToolDefInput[] {
  const problemas: string[] = [];
  const parsed: ToolDefInput[] = [];
  const vistos = new Set<string>();
  input.forEach((raw, i) => {
    const result = ToolDefInput.safeParse(raw);
    if (!result.success) {
      problemas.push(...issuesOf(result.error).map((p) => `herramienta ${i}.${p}`));
      return;
    }
    const tool = result.data;
    if (!tool.toolId.startsWith(`${ORIGIN_OF_KIND[kind]}.`)) {
      problemas.push(`herramienta ${i}: el id ${tool.toolId} no corresponde al tipo de fuente ${kind}`);
    }
    if (vistos.has(tool.toolId)) problemas.push(`herramienta ${i}: id repetido ${tool.toolId}`);
    vistos.add(tool.toolId);
    parsed.push(tool);
  });
  if (problemas.length > 0) throw new ConfigValidationError("Herramientas inválidas", problemas);
  return parsed;
}
