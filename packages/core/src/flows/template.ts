/**
 * Plantillas de instrucciones de los agentes. Marcadores admitidos:
 *   {{entrada.texto}}                  mensaje del cliente del turno
 *   {{contexto.<id>}}                  fuente de contexto declarada por el agente
 *   {{nodo.<id>.salida.<campo>}}       salida de un nodo anterior del flujo
 * Cualquier otra forma es un marcador no válido.
 */

export type TemplateRef =
  | { tipo: "entrada"; campo: string }
  | { tipo: "contexto"; id: string }
  | { tipo: "nodo"; nodoId: string; campo: string };

const SEGMENT = /^[a-z][a-z0-9_]*$/;
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;

export function parseTemplateRef(text: string): TemplateRef | null {
  const parts = text.split(".");
  if (parts.length === 2 && parts[0] === "entrada" && SEGMENT.test(parts[1] ?? "")) {
    return { tipo: "entrada", campo: parts[1] as string };
  }
  if (parts.length === 2 && parts[0] === "contexto" && SEGMENT.test(parts[1] ?? "")) {
    return { tipo: "contexto", id: parts[1] as string };
  }
  if (parts.length === 4 && parts[0] === "nodo" && parts[2] === "salida") {
    const [, nodoId, , campo] = parts;
    if (nodoId && campo && SEGMENT.test(nodoId) && SEGMENT.test(campo)) {
      return { tipo: "nodo", nodoId, campo };
    }
  }
  return null;
}

export interface TemplateScan {
  refs: TemplateRef[];
  /** Texto de cada marcador que no se pudo interpretar, o descripción de un par mal formado. */
  invalid: string[];
}

/** Localiza los marcadores de una plantilla y detecta llaves sueltas o mal emparejadas. */
export function scanTemplate(template: string): TemplateScan {
  const refs: TemplateRef[] = [];
  const invalid: string[] = [];
  let matches = 0;
  for (const match of template.matchAll(PLACEHOLDER)) {
    matches += 1;
    const ref = parseTemplateRef(match[1] ?? "");
    if (ref) refs.push(ref);
    else invalid.push(match[0]);
  }
  const opens = template.split("{{").length - 1;
  const closes = template.split("}}").length - 1;
  if (opens !== matches || closes !== opens) invalid.push("llaves sin emparejar");
  return { refs, invalid };
}

/**
 * Sustituye cada marcador válido por `resolve(ref)`. El valor se escribe como JSON para que el
 * dato de otro nodo o de un cliente no pueda cerrar el bloque de instrucciones.
 */
export function renderTemplate(template: string, resolve: (ref: TemplateRef) => unknown): string {
  return template.replace(PLACEHOLDER, (whole, inner: string) => {
    const ref = parseTemplateRef(inner);
    if (!ref) return whole;
    const value = resolve(ref);
    return value === undefined ? "null" : JSON.stringify(value);
  });
}
