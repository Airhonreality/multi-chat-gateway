/**
 * Reencola los medios ya hechos (`done`) de la cola de historial cuyo id es >= umbral. Vuelven a `pending` y el
 * carril de medios los procesa otra vez con el código actual (un medio que ya tenía objeto queda igual: la
 * ingesta es idempotente por clave del proveedor). Usa los métodos de la cola, no SQL escrito a mano.
 *
 * Uso (desde apps/gateway-baileys):
 *   pnpm exec tsx scripts/reencolar-medios.ts --db <ruta/history.sqlite> [--desde 6597] [--dry-run]
 *
 * --dry-run abre la base en solo lectura, cuenta los candidatos y no escribe. Sin él, reencola en un solo UPDATE.
 * Sin --desde el umbral es 6597. Imprime un JSON con los conteos.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { HistoryStore } from "../src/history/store";

export const DESDE_POR_DEFECTO = 6597;

export interface ReencolarOpciones {
  readonly file: string;
  readonly desde: number;
  readonly dryRun: boolean;
}

export interface ResultadoReencolado {
  readonly dryRun: boolean;
  readonly desde: number;
  /** Medios `done` con id >= desde (lo que se reencolaría). */
  readonly candidatos: number;
  /** Elementos que realmente pasaron a pending (0 en dry-run). */
  readonly reencolados: number;
  readonly pendientesAntes: number;
  readonly pendientesDespues: number;
}

/** Lee los argumentos de la línea de órdenes. Lanza un error con un mensaje claro si el uso es incorrecto. */
export function leerArgumentos(argv: readonly string[]): ReencolarOpciones {
  let file: string | undefined;
  let desde = DESDE_POR_DEFECTO;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--db") {
      i += 1;
      file = valorDe(argv, i, "--db");
    } else if (arg === "--desde") {
      i += 1;
      const texto = valorDe(argv, i, "--desde");
      if (!/^\d+$/.test(texto) || Number(texto) < 1) throw new Error(`--desde debe ser un entero positivo (recibido: ${texto})`);
      desde = Number(texto);
    } else {
      throw new Error(`argumento desconocido: ${arg ?? ""}`);
    }
  }
  if (!file) throw new Error("falta --db <ruta a history.sqlite>");
  return { file: path.resolve(file), desde, dryRun };
}

function valorDe(argv: readonly string[], i: number, nombre: string): string {
  const valor = argv[i];
  if (valor === undefined || valor.startsWith("--")) throw new Error(`${nombre} necesita un valor`);
  return valor;
}

/**
 * Reencola (o, con dryRun, solo cuenta) los medios `done` con id >= desde. La base debe existir: no se crea una
 * vacía por una ruta mal escrita.
 */
export function reencolarMedios(opciones: ReencolarOpciones & { readonly now?: number }): ResultadoReencolado {
  if (!fs.existsSync(opciones.file)) throw new Error(`no existe la base: ${opciones.file}`);
  const store = new HistoryStore(opciones.file, { readOnly: opciones.dryRun });
  try {
    const antes = store.queueCounts();
    const candidatos = store.countMediaDoneFrom(opciones.desde);
    if (opciones.dryRun) {
      return { dryRun: true, desde: opciones.desde, candidatos, reencolados: 0, pendientesAntes: antes.pending, pendientesDespues: antes.pending };
    }
    const reencolados = store.requeueMediaDoneFrom(opciones.desde, opciones.now ?? Date.now());
    return {
      dryRun: false,
      desde: opciones.desde,
      candidatos,
      reencolados,
      pendientesAntes: antes.pending,
      pendientesDespues: store.queueCounts().pending,
    };
  } finally {
    store.close();
  }
}

// Ejecución directa (no al importarlo desde las pruebas).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const resultado = reencolarMedios(leerArgumentos(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`reencolar-medios: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
