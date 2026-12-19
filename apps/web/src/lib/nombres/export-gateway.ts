import { createHmac } from "node:crypto";
import { nombreRealWhatsapp } from "@agency/db";

/**
 * Export de nombres reales del gateway (history_names) para normalizar la base web sin abrir la base del gateway.
 *
 * Cada línea es JSON: { "h": HMAC-SHA256(clave, jid) en hexadecimal, "nombre": texto, "fuente": origen }.
 * Los identificadores (JID) no viajan en claro: el lado web los vuelve a calcular con la misma clave para buscar.
 * La clave (MCG_NOMBRES_CLAVE) la comparten el export y la normalización; sin ella no hay coincidencias.
 * Un hash sin clave se revierte por fuerza bruta (un teléfono es un espacio pequeño), por eso es HMAC.
 */

export const LONGITUD_MINIMA_CLAVE = 16;

export function hashIdentificador(clave: string, jid: string): string {
  return createHmac("sha256", clave).update(jid.trim()).digest("hex");
}

/** Cadena fija cuyo HMAC va en la primera línea del export: permite comprobar la clave antes de normalizar. */
const CADENA_CONTROL = "mcg-nombres-control";

/** true si la línea de control del export se calcula con esta clave (una clave distinta no encuentra ningún nombre). */
export function claveCoincideConExport(clave: string, control: string | null): boolean {
  return control !== null && control === hashIdentificador(clave, CADENA_CONTROL);
}

export interface FilaNombreGateway {
  jid: string;
  name: string;
  source: string;
}

/** Solo exporta nombres reales (ver nombreRealWhatsapp): un handle, "(sin nombre)" o un número no se exporta. */
export function exportarNombresGateway(
  filas: readonly FilaNombreGateway[],
  clave: string,
): { texto: string; exportados: number; omitidos: number } {
  if (clave.length < LONGITUD_MINIMA_CLAVE) throw new Error(`la clave debe tener al menos ${LONGITUD_MINIMA_CLAVE} caracteres`);
  const lineas: string[] = [JSON.stringify({ control: hashIdentificador(clave, CADENA_CONTROL) })];
  let omitidos = 0;
  for (const fila of filas) {
    const nombre = nombreRealWhatsapp(fila.name);
    if (!fila.jid.trim() || nombre === null) {
      omitidos++;
      continue;
    }
    lineas.push(JSON.stringify({ h: hashIdentificador(clave, fila.jid), nombre, fuente: fila.source }));
  }
  return { texto: lineas.map((l) => `${l}\n`).join(""), exportados: lineas.length - 1, omitidos };
}

/**
 * Lee el export. La línea de control se devuelve aparte (ver claveCoincideConExport). Las líneas que no son JSON,
 * no traen hash o traen un nombre que no es real se cuentan y se ignoran.
 */
export function leerExportNombres(texto: string): {
  nombres: Map<string, string>;
  lineasInvalidas: number;
  control: string | null;
} {
  const nombres = new Map<string, string>();
  let lineasInvalidas = 0;
  let control: string | null = null;
  for (const linea of texto.split("\n")) {
    if (linea.trim() === "") continue;
    let valor: unknown;
    try {
      valor = JSON.parse(linea);
    } catch {
      lineasInvalidas++;
      continue;
    }
    const { control: lineaControl, h, nombre } = (valor ?? {}) as { control?: unknown; h?: unknown; nombre?: unknown };
    if (typeof lineaControl === "string") {
      control = lineaControl;
      continue;
    }
    if (typeof h !== "string" || !/^[0-9a-f]{64}$/.test(h) || typeof nombre !== "string" || nombreRealWhatsapp(nombre) === null) {
      lineasInvalidas++;
      continue;
    }
    nombres.set(h, nombreRealWhatsapp(nombre)!);
  }
  return { nombres, lineasInvalidas, control };
}
