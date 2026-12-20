import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { anadirIntervencion } from "./diario";

/**
 * Entrada del pipeline para registrar intervenciones manuales en el diario de una pasada (C10, diseño §6):
 *   pnpm --filter web pipeline intervencion --pasada <carpeta> --motivo "<texto>"
 * Solo escribe el diario de la carpeta de la pasada. No abre la base (D9).
 */
export interface ResultadoCli {
  codigo: number;
  mensaje: string;
}

const USO = 'Uso: pipeline intervencion --pasada <carpeta> --motivo "<texto>"';

function valorDe(argumentos: readonly string[], nombre: string): string | undefined {
  const posicion = argumentos.indexOf(nombre);
  return posicion >= 0 ? argumentos[posicion + 1] : undefined;
}

/** Ejecuta un comando del pipeline. Devuelve el código de salida y el mensaje; no termina el proceso. */
export function ejecutarCli(argv: readonly string[], ahora: Date = new Date()): ResultadoCli {
  const [orden, ...argumentos] = argv;
  if (orden !== "intervencion") return { codigo: 2, mensaje: USO };
  const pasada = valorDe(argumentos, "--pasada");
  const motivo = valorDe(argumentos, "--motivo");
  if (pasada === undefined || motivo === undefined) return { codigo: 2, mensaje: `Faltan --pasada o --motivo. ${USO}` };
  try {
    anadirIntervencion({ carpeta: path.resolve(pasada), motivo, momento: ahora });
    return { codigo: 0, mensaje: "Intervención registrada en el diario de la pasada." };
  } catch (error) {
    return { codigo: 1, mensaje: error instanceof Error ? error.message : String(error) };
  }
}

// Ejecución directa (pnpm --filter web pipeline ...). Al importarlo desde una prueba no hace nada.
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const resultado = ejecutarCli(process.argv.slice(2));
  process.stdout.write(`${resultado.mensaje}\n`);
  process.exitCode = resultado.codigo;
}
