/*
 * Referencias al entorno del operador en la configuración de fuentes MCP (CLI y app). Ningún valor sensible va a la configuración guardada: la
 * capa de persistencia rechaza claves como `Authorization` o `token` en `config` (ver
 * packages/db/src/agent-config.ts) y los secretos deben ir a `secret_refs`. Como el catálogo de
 * `pnpm secrets:set` es cerrado, en esta versión las cabeceras y variables de entorno se declaran
 * como referencias al entorno del operador, y el valor se lee al conectar:
 *
 *   "cabeceras":  [{ "cabecera": "Authorization", "desdeEntorno": "DOCS_TOKEN" }]   (http)
 *   "entorno":    [{ "variable": "API_URL", "desdeEntorno": "DOCS_API_URL" }]      (stdio)
 *
 * Este módulo nunca imprime valores: los mensajes citan rutas de campo y nombres de variable.
 * Lo usan la CLI (`pnpm agentes`) y el turno de los flujos (apps/web), así la regla es una sola.
 */
import { parseConfigServidorMcp } from "./config";

const NOMBRE_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const NOMBRE_CABECERA = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** Campos de la configuración MCP que llevan valores del entorno, con el nombre de su destino. */
const LISTAS = [
  { campo: "cabeceras", destino: "cabecera" },
  { campo: "entorno", destino: "variable" },
] as const;

interface Referencia {
  desdeEntorno: string;
  /** Nombre de cabecera o de variable de destino (la clave depende de la lista). */
  [destino: string]: string;
}

/** Forma exacta de una entrada: { <destino>: nombre, desdeEntorno: variable }. Nada más. */
function esReferencia(valor: unknown, destino: string): valor is Referencia {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) return false;
  const claves = Object.keys(valor).sort();
  const esperadas = [destino, "desdeEntorno"].sort();
  if (claves.length !== 2 || claves[0] !== esperadas[0] || claves[1] !== esperadas[1]) return false;
  const reg = valor as Record<string, unknown>;
  const variable = reg.desdeEntorno;
  const nombre = reg[destino];
  if (typeof variable !== "string" || !NOMBRE_VARIABLE.test(variable)) return false;
  if (typeof nombre !== "string" || nombre.length === 0) return false;
  return destino === "cabecera" ? NOMBRE_CABECERA.test(nombre) : NOMBRE_VARIABLE.test(nombre);
}

/** Problemas de forma de la configuración. Lista vacía = válida. Nunca incluye valores. */
export function problemasConfigMcp(config: unknown): string[] {
  if (!config || typeof config !== "object" || Array.isArray(config)) return ["config: debe ser un objeto"];
  const problemas: string[] = [];
  const registro = config as Record<string, unknown>;

  for (const { campo, destino } of LISTAS) {
    const lista = registro[campo];
    if (lista === undefined) continue;
    if (!Array.isArray(lista)) {
      problemas.push(`${campo}: debe ser una lista de {"${destino}", "desdeEntorno"}; no admite valores literales`);
      continue;
    }
    lista.forEach((entrada, i) => {
      if (!esReferencia(entrada, destino)) {
        problemas.push(`${campo}[${i}]: usa {"${destino}": "NOMBRE", "desdeEntorno": "VARIABLE"}; no admite valores literales`);
      }
    });
  }
  if (problemas.length > 0) return problemas;

  // Validación de forma con valores ficticios: comprueba URL, comando, transporte y el resto de campos.
  try {
    parseConfigServidorMcp(sustituir(registro, () => "valor-ficticio"));
  } catch (error) {
    // El error de parseConfigServidorMcp solo cita rutas de campo; con valores ficticios no hay datos reales.
    problemas.push(error instanceof Error ? error.message : "configuración no válida");
  }
  return problemas;
}

/** Variables de entorno que la configuración necesita y que no están definidas. Sin valores. */
export function variablesFaltantes(config: unknown, entorno: Readonly<Record<string, string | undefined>>): string[] {
  const faltantes = new Set<string>();
  for (const nombre of variablesReferenciadas(config)) {
    if (entorno[nombre] === undefined || entorno[nombre] === "") faltantes.add(nombre);
  }
  return [...faltantes];
}

export function variablesReferenciadas(config: unknown): string[] {
  const nombres: string[] = [];
  if (!config || typeof config !== "object") return nombres;
  for (const { campo, destino } of LISTAS) {
    const lista = (config as Record<string, unknown>)[campo];
    if (!Array.isArray(lista)) continue;
    for (const entrada of lista) if (esReferencia(entrada, destino)) nombres.push(entrada.desdeEntorno);
  }
  return nombres;
}

/**
 * Sustituye las referencias por los valores del entorno y devuelve la configuración que entiende el
 * adaptador MCP (cabeceras y entorno como registros). Lanza si falta alguna variable: el mensaje
 * nombra la variable, nunca un valor. No cambia la configuración original.
 */
export function resolverConfigMcp(config: unknown, entorno: Readonly<Record<string, string | undefined>>): Record<string, unknown> {
  const faltantes = variablesFaltantes(config, entorno);
  if (faltantes.length > 0) {
    throw new Error(`Faltan variables de entorno: ${faltantes.join(", ")}`);
  }
  return sustituir(config as Record<string, unknown>, (nombre) => entorno[nombre] as string);
}

/** Pasa de listas de referencias a registros; `valorDe` da el valor de cada variable. */
function sustituir(registro: Record<string, unknown>, valorDe: (nombre: string) => string): Record<string, unknown> {
  const copia: Record<string, unknown> = { ...registro };
  for (const { campo, destino } of LISTAS) {
    const lista = registro[campo];
    if (!Array.isArray(lista)) continue;
    const mapa: Record<string, string> = {};
    for (const entrada of lista) {
      if (esReferencia(entrada, destino)) {
        const clave = entrada[destino] as string;
        mapa[clave] = valorDe(entrada.desdeEntorno);
      }
    }
    copia[campo] = mapa;
  }
  return copia;
}

/** Comandos stdio permitidos por el operador, desde AGENTES_MCP_COMANDOS (separados por comas). */
export function comandosPermitidosDesde(entorno: Readonly<Record<string, string | undefined>>): string[] {
  return (entorno.AGENTES_MCP_COMANDOS ?? "")
    .split(",")
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
}
