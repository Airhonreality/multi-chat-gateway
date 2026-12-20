/**
 * Diario de intervenciones de una pasada (C10, diseño docs/diseno-pipeline.md §6). Cada línea es una acción que cuenta
 * para el criterio: una intervención manual sobre la base, un reinicio de proceso o un script ajeno que la toca.
 * Nunca lleva contenido de mensajes. Función pura: el fichero lo escribe y lo lee el adaptador de apps/web.
 */

export const TIPOS_INTERVENCION = ["manual", "reinicio", "script_ajeno"] as const;
export type TipoIntervencion = (typeof TIPOS_INTERVENCION)[number];

export interface EntradaDiario {
  tipo: TipoIntervencion;
  /** Momento de la acción, en ISO-8601 UTC. */
  momento: string;
  /** Texto libre que dice qué se hizo. */
  motivo: string;
}

/** Longitud máxima del motivo: un texto corto, no un volcado. */
export const LIMITE_MOTIVO = 500;

export interface CrearEntradaDiarioInput {
  tipo: TipoIntervencion;
  motivo: string;
  momento: Date;
}

/** Crea una entrada validada. El motivo se recorta; un motivo vacío o demasiado largo se rechaza. */
export function crearEntradaDiario(input: CrearEntradaDiarioInput): EntradaDiario {
  if (Number.isNaN(input.momento.getTime())) throw new Error("El momento de la intervención no es una fecha válida");
  const motivo = input.motivo.trim();
  if (motivo.length === 0) throw new Error("El motivo de la intervención no puede estar vacío");
  if (motivo.length > LIMITE_MOTIVO) throw new Error(`El motivo de la intervención supera ${LIMITE_MOTIVO} caracteres`);
  return { tipo: input.tipo, momento: input.momento.toISOString(), motivo };
}

/** Una entrada en una sola línea de texto (JSON sin saltos de línea). */
export function serializarEntradaDiario(entrada: EntradaDiario): string {
  return JSON.stringify(entrada);
}

export interface DiarioLeido {
  entradas: EntradaDiario[];
  /** Líneas con texto que no son una entrada válida. Se cuentan: una línea ilegible deja la pasada sin validar. */
  lineasNoValidas: number;
}

/** Lee el diario línea a línea. Las líneas vacías no cuentan; las ilegibles se cuentan en `lineasNoValidas`. */
export function parseDiario(texto: string): DiarioLeido {
  const entradas: EntradaDiario[] = [];
  let lineasNoValidas = 0;
  for (const linea of texto.split("\n")) {
    if (linea.trim() === "") continue;
    const entrada = leerEntrada(linea);
    if (entrada === null) lineasNoValidas += 1;
    else entradas.push(entrada);
  }
  return { entradas, lineasNoValidas };
}

function leerEntrada(linea: string): EntradaDiario | null {
  let valor: unknown;
  try {
    valor = JSON.parse(linea);
  } catch {
    return null;
  }
  if (typeof valor !== "object" || valor === null) return null;
  const { tipo, momento, motivo } = valor as Record<string, unknown>;
  if (typeof tipo !== "string" || !(TIPOS_INTERVENCION as readonly string[]).includes(tipo)) return null;
  if (typeof momento !== "string" || Number.isNaN(Date.parse(momento))) return null;
  if (typeof motivo !== "string") return null;
  return { tipo: tipo as TipoIntervencion, momento, motivo };
}
