/*
 * Utilidades compartidas por los grupos de `pnpm agentes`: lectura de archivos JSON y de opciones
 * obligatorias. Los errores de lectura no citan el contenido del archivo (puede llevar datos sensibles).
 */
import { CliError, EXIT, type Resultado } from "../cli";
import type { Dependencias } from "../contexto";

export interface EntradaAccion {
  posicionales: string[];
  opciones: Record<string, string | true>;
}

export type Ejecutor = (accion: string, entrada: EntradaAccion, deps: Dependencias) => Promise<Resultado>;

/** Valor de una opción de tipo valor. Lanza de uso si falta: el análisis ya lo valida, esto lo tipa. */
export function opcionTexto(opciones: Record<string, string | true>, nombre: string): string | undefined {
  const valor = opciones[nombre];
  return typeof valor === "string" ? valor : undefined;
}

export function requerirOpcion(opciones: Record<string, string | true>, nombre: string): string {
  const valor = opcionTexto(opciones, nombre);
  if (valor === undefined) throw new CliError("USO", `Falta la opción --${nombre}`, EXIT.USO);
  return valor;
}

/** Lee y parsea un JSON. Nunca incluye el contenido del archivo en el mensaje de error. */
export async function leerJson(deps: Dependencias, ruta: string): Promise<unknown> {
  let texto: string;
  try {
    texto = await deps.leerArchivo(ruta);
  } catch {
    throw new CliError("ARCHIVO_NO_LEIDO", `No se pudo leer el archivo ${ruta}`, EXIT.USO);
  }
  try {
    return JSON.parse(texto) as unknown;
  } catch {
    throw new CliError("JSON_INVALIDO", `El archivo ${ruta} no es JSON válido`, EXIT.VALIDACION);
  }
}

/** Resultado de texto más objetos, con código de éxito. */
export function ok(lineas: string[], objetos: Array<Record<string, unknown>>): Resultado {
  return { salida: EXIT.OK, lineas, objetos };
}

/** Ruta de archivo de la opción --archivo. */
export function rutaDe(entrada: EntradaAccion): string {
  return requerirOpcion(entrada.opciones, "archivo");
}
