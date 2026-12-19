/**
 * Reencola medios de la cola de historial. Vuelven a `pending` y el carril de medios los procesa otra vez con el
 * código actual (un medio que ya tenía objeto queda igual: la ingesta es idempotente por clave del proveedor).
 * Usa los métodos de la cola, no SQL escrito a mano.
 *
 * Dos selecciones:
 *   - Por umbral: los medios `done` con id >= --desde (por defecto 6597).
 *   - Por lista: `--ids <fichero>`, una id de cola por línea. Solo se reencolan medios `done` o `dead` con esas ids;
 *     el resto se informa en `noElegibles` y no se toca.
 *
 * Uso (desde apps/gateway-baileys):
 *   pnpm exec tsx scripts/reencolar-medios.ts --db <ruta/history.sqlite> [--desde 6597] [--dry-run]
 *   pnpm exec tsx scripts/reencolar-medios.ts --db <ruta/history.sqlite> --ids <fichero> [--dry-run]
 *
 * --dry-run abre la base en solo lectura, cuenta y no escribe. Sin él, reencola en una sola transacción.
 * Imprime un JSON con los conteos. --desde y --ids no se combinan.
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
  /** Ruta del fichero de ids (`--ids`). Si está, la selección es por lista y `desde` no se usa. */
  readonly idsFile?: string;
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

export interface ReencolarPorIdsOpciones {
  readonly file: string;
  readonly ids: readonly number[];
  readonly dryRun: boolean;
}

export interface ResultadoPorIds {
  readonly dryRun: boolean;
  /** Ids distintas de la lista. */
  readonly solicitados: number;
  /** Medios `done` o `dead` entre las ids (los que se reencolan). */
  readonly elegibles: number;
  /** Elementos que realmente pasaron a pending (0 en dry-run). */
  readonly reencolados: number;
  /** Ids que no se reencolan (no existen, no son medios, o no están `done` ni `dead`), ordenadas. */
  readonly noElegibles: number[];
  readonly pendientesAntes: number;
  readonly pendientesDespues: number;
}

/** Lee los argumentos de la línea de órdenes. Lanza un error con un mensaje claro si el uso es incorrecto. */
export function leerArgumentos(argv: readonly string[]): ReencolarOpciones {
  let file: string | undefined;
  let desde = DESDE_POR_DEFECTO;
  let desdeExplicito = false;
  let idsFile: string | undefined;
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
      desdeExplicito = true;
    } else if (arg === "--ids") {
      i += 1;
      idsFile = path.resolve(valorDe(argv, i, "--ids"));
    } else {
      throw new Error(`argumento desconocido: ${arg ?? ""}`);
    }
  }
  if (!file) throw new Error("falta --db <ruta a history.sqlite>");
  if (idsFile !== undefined && desdeExplicito) throw new Error("--ids y --desde no se combinan: elige una selección");
  return { file: path.resolve(file), desde, dryRun, ...(idsFile !== undefined ? { idsFile } : {}) };
}

function valorDe(argv: readonly string[], i: number, nombre: string): string {
  const valor = argv[i];
  if (valor === undefined || valor.startsWith("--")) throw new Error(`${nombre} necesita un valor`);
  return valor;
}

/** Ids de cola de un texto: una por línea. Ignora líneas vacías, quita duplicados y rechaza lo que no es un entero positivo. */
export function leerIdsDeTexto(texto: string): number[] {
  const ids: number[] = [];
  texto.split(/\r?\n/).forEach((linea, indice) => {
    const valor = linea.trim();
    if (valor === "") return;
    if (!/^\d+$/.test(valor) || Number(valor) < 1) {
      throw new Error(`línea ${indice + 1}: se esperaba una id de cola (entero positivo), recibido "${valor}"`);
    }
    ids.push(Number(valor));
  });
  if (ids.length === 0) throw new Error("el fichero de ids no contiene ids");
  return [...new Set(ids)];
}

/** Ids de cola de un fichero (ver leerIdsDeTexto). */
export function leerIdsDeFichero(file: string): number[] {
  let texto: string;
  try {
    texto = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`no se puede leer --ids ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return leerIdsDeTexto(texto);
}

function asegurarBase(file: string): void {
  if (!fs.existsSync(file)) throw new Error(`no existe la base: ${file}`);
}

/**
 * Reencola (o, con dryRun, solo cuenta) los medios `done` con id >= desde. La base debe existir: no se crea una
 * vacía por una ruta mal escrita.
 */
export function reencolarMedios(opciones: ReencolarOpciones & { readonly now?: number }): ResultadoReencolado {
  asegurarBase(opciones.file);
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

/**
 * Reencola (o, con dryRun, solo cuenta) los medios `done` o `dead` cuya id esté en la lista. La escritura usa la misma
 * condición que el conteo, así que lo que se informa como reencolado es lo que cambió.
 */
export function reencolarMediosPorIds(opciones: ReencolarPorIdsOpciones & { readonly now?: number }): ResultadoPorIds {
  asegurarBase(opciones.file);
  const ids = [...new Set(opciones.ids)];
  const store = new HistoryStore(opciones.file, { readOnly: opciones.dryRun });
  try {
    const antes = store.queueCounts();
    const elegibles = new Set(
      store
        .queueItemsByIds(ids)
        .filter((item) => item.kind === "media" && (item.status === "done" || item.status === "dead"))
        .map((item) => item.id),
    );
    const noElegibles = ids.filter((id) => !elegibles.has(id)).sort((a, b) => a - b);
    if (opciones.dryRun) {
      return {
        dryRun: true,
        solicitados: ids.length,
        elegibles: elegibles.size,
        reencolados: 0,
        noElegibles,
        pendientesAntes: antes.pending,
        pendientesDespues: antes.pending,
      };
    }
    const reencolados = store.requeueMediaByIds(ids, opciones.now ?? Date.now());
    return {
      dryRun: false,
      solicitados: ids.length,
      elegibles: elegibles.size,
      reencolados,
      noElegibles,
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
    const opciones = leerArgumentos(process.argv.slice(2));
    const resultado =
      opciones.idsFile !== undefined
        ? reencolarMediosPorIds({ file: opciones.file, ids: leerIdsDeFichero(opciones.idsFile), dryRun: opciones.dryRun })
        : reencolarMedios(opciones);
    process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`reencolar-medios: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
