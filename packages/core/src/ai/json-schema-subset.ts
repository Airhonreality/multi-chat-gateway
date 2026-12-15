import type { JsonSchemaNode } from "@agency/contracts";

/**
 * Validador mínimo para el subconjunto de JSON Schema de `JsonSchemaNode` (contracts).
 *
 * Por qué no un validador externo: el lockfile solo contiene ajv 6 como dependencia transitiva
 * de eslint. Depender de ella sin declararla es frágil, y el subconjunto que necesitamos
 * (tipos, propiedades, requeridos, enum, límites) cabe en unas decenas de líneas.
 *
 * Las palabras clave fuera del subconjunto nunca llegan aquí: contracts las rechaza al
 * registrar la herramienta.
 */
export interface SchemaIssue {
  /** Ruta con notación de punto; vacía para la raíz. */
  path: string;
  message: string;
}

function jsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function matchesType(node: JsonSchemaNode, value: unknown): boolean {
  switch (node.type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return jsonType(value) === "object";
  }
}

function walk(node: JsonSchemaNode, value: unknown, path: string, out: SchemaIssue[]): void {
  if (!matchesType(node, value)) {
    out.push({ path, message: `se esperaba ${node.type}` });
    return;
  }

  if (node.enum !== undefined && !node.enum.includes(value as string | number | boolean)) {
    out.push({ path, message: "valor fuera de la lista permitida" });
  }

  if (typeof value === "string") {
    const length = [...value].length;
    if (node.minLength !== undefined && length < node.minLength) out.push({ path, message: "cadena demasiado corta" });
    if (node.maxLength !== undefined && length > node.maxLength) out.push({ path, message: "cadena demasiado larga" });
  }

  if (typeof value === "number") {
    if (node.minimum !== undefined && value < node.minimum) out.push({ path, message: "número por debajo del mínimo" });
    if (node.maximum !== undefined && value > node.maximum) out.push({ path, message: "número por encima del máximo" });
    if (node.exclusiveMinimum !== undefined && value <= node.exclusiveMinimum) {
      out.push({ path, message: "número no mayor que el mínimo exclusivo" });
    }
  }

  if (Array.isArray(value)) {
    if (node.minItems !== undefined && value.length < node.minItems) out.push({ path, message: "pocos elementos" });
    if (node.maxItems !== undefined && value.length > node.maxItems) out.push({ path, message: "demasiados elementos" });
    if (node.items !== undefined) {
      value.forEach((item, i) => walk(node.items as JsonSchemaNode, item, `${path}[${i}]`, out));
    }
  }

  if (jsonType(value) === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of node.required ?? []) {
      if (!(key in obj)) out.push({ path: join(path, key), message: "campo obligatorio ausente" });
    }
    const props = node.properties ?? {};
    for (const [key, child] of Object.entries(props)) {
      if (key in obj && obj[key] !== undefined) walk(child, obj[key], join(path, key), out);
    }
    if (node.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in props)) out.push({ path: join(path, key), message: "campo no permitido" });
      }
    }
  }
}

function join(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

/** Devuelve los problemas encontrados; lista vacía si `value` cumple `schema`. */
export function validateAgainstSchema(schema: JsonSchemaNode, value: unknown): SchemaIssue[] {
  const out: SchemaIssue[] = [];
  walk(schema, value, "", out);
  return out;
}
