import * as fs from "node:fs";
import * as path from "node:path";
import { crearEntradaDiario, parseDiario, serializarEntradaDiario, type DiarioLeido, type TipoIntervencion } from "@agency/core";

/** Nombre del diario dentro de la carpeta de la pasada (diseño §6). */
export const NOMBRE_DIARIO = "diario-intervenciones.jsonl";

export interface AnadirIntervencionInput {
  /** Carpeta de la pasada. Debe existir. */
  carpeta: string;
  motivo: string;
  /** Por defecto, ahora. */
  momento?: Date;
  /** Por defecto, una intervención manual. */
  tipo?: TipoIntervencion;
}

/**
 * Registra una intervención en el diario de la pasada (C10). Solo añade una línea: nunca reescribe lo anterior.
 * El fichero se crea con permisos 0600 (diseño §6). Un motivo vacío se rechaza antes de tocar el fichero.
 */
export function anadirIntervencion(input: AnadirIntervencionInput): void {
  const entrada = crearEntradaDiario({
    tipo: input.tipo ?? "manual",
    motivo: input.motivo,
    momento: input.momento ?? new Date(),
  });
  const archivo = path.join(input.carpeta, NOMBRE_DIARIO);
  const descriptor = fs.openSync(archivo, "a", 0o600);
  try {
    fs.writeSync(descriptor, `${serializarEntradaDiario(entrada)}\n`);
  } finally {
    fs.closeSync(descriptor);
  }
}

/** Lee el diario de la pasada. Sin fichero, el diario está vacío: es un ciclo automático (C10 = 0). */
export function leerDiario(carpeta: string): DiarioLeido {
  const archivo = path.join(carpeta, NOMBRE_DIARIO);
  if (!fs.existsSync(archivo)) return { entradas: [], lineasNoValidas: 0 };
  return parseDiario(fs.readFileSync(archivo, "utf8"));
}
