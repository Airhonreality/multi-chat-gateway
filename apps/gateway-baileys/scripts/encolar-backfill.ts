/**
 * Encola el backfill de chats cerrados sin recorrer. Un chat quedó `complete` sin cursor (regla A: la sincronización
 * terminó sin ancla) y después recibió su ancla entrante: nunca se recorrió, porque el ancla no encolaba su backfill.
 * El servicio ya corrige esto al llegar un ancla nuevo; este script repara los chats que quedaron así antes.
 * Reabre cada chat elegible (pasa a `pending` y encola su backfill) con el mismo método de la cola que usa el servicio.
 *
 * Uso (desde apps/gateway-baileys), con el gateway parado o reiniciado con esta versión:
 *   pnpm exec tsx scripts/encolar-backfill.ts --db <ruta/history.sqlite> --chats <fichero> [--dry-run]
 *
 * <fichero>: un JID de chat por línea. --dry-run abre la base en solo lectura y no escribe. Imprime un JSON con los
 * conteos (sin JIDs).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { HistoryStore } from "../src/history/store";

export interface EncolarBackfillOpciones {
  readonly file: string;
  readonly jids: readonly string[];
  readonly dryRun: boolean;
}

export interface ResultadoEncolado {
  readonly dryRun: boolean;
  /** JIDs distintos de la lista. */
  readonly solicitados: number;
  /** Chats cerrados sin recorrer entre la lista (los que se reabren). */
  readonly elegibles: number;
  /** Chats reabiertos de verdad (0 en dry-run). */
  readonly reabiertos: number;
  /** Chats de la lista que no se reabren (no existen, o no cumplen la condición). Solo el conteo, sin JIDs. */
  readonly noElegibles: number;
}

/** JIDs de un texto: uno por línea. Ignora líneas vacías, quita duplicados y rechaza lo que no tiene forma de JID. */
export function leerJidsDeTexto(texto: string): string[] {
  const jids: string[] = [];
  texto.split(/\r?\n/).forEach((linea, indice) => {
    const valor = linea.trim();
    if (valor === "") return;
    if (!valor.includes("@")) {
      throw new Error(`línea ${indice + 1}: se esperaba un JID de chat (p. ej. 123@s.whatsapp.net)`);
    }
    jids.push(valor);
  });
  if (jids.length === 0) throw new Error("el fichero de chats no contiene JIDs");
  return [...new Set(jids)];
}

/** JIDs de un fichero (ver leerJidsDeTexto). */
export function leerJidsDeFichero(file: string): string[] {
  let texto: string;
  try {
    texto = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`no se puede leer --chats ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return leerJidsDeTexto(texto);
}

/**
 * Reabre (o, con dryRun, solo cuenta) los chats de la lista que están cerrados sin recorrer. La condición vive en la
 * cola (`isUnwalkedChat`) y la escritura usa la misma (`reopenUnwalkedChat`), así que el conteo y la escritura coinciden.
 */
export function encolarBackfillCerrados(opciones: EncolarBackfillOpciones & { readonly now?: number }): ResultadoEncolado {
  if (!fs.existsSync(opciones.file)) throw new Error(`no existe la base: ${opciones.file}`);
  const jids = [...new Set(opciones.jids)];
  const store = new HistoryStore(opciones.file, { readOnly: opciones.dryRun });
  try {
    const elegibles = jids.filter((jid) => store.isUnwalkedChat(jid)).length;
    if (opciones.dryRun) {
      return { dryRun: true, solicitados: jids.length, elegibles, reabiertos: 0, noElegibles: jids.length - elegibles };
    }
    const now = opciones.now ?? Date.now();
    const reabiertos = jids.filter((jid) => store.reopenUnwalkedChat(jid, now)).length;
    return { dryRun: false, solicitados: jids.length, elegibles, reabiertos, noElegibles: jids.length - reabiertos };
  } finally {
    store.close();
  }
}

function leerArgumentos(argv: readonly string[]): { file: string; chatsFile: string; dryRun: boolean } {
  let file: string | undefined;
  let chatsFile: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--db" || arg === "--chats") {
      i += 1;
      const valor = argv[i];
      if (valor === undefined || valor.startsWith("--")) throw new Error(`${arg} necesita un valor`);
      if (arg === "--db") file = valor;
      else chatsFile = valor;
    } else {
      throw new Error(`argumento desconocido: ${arg ?? ""}`);
    }
  }
  if (!file) throw new Error("falta --db <ruta a history.sqlite>");
  if (!chatsFile) throw new Error("falta --chats <fichero de JIDs>");
  return { file: path.resolve(file), chatsFile: path.resolve(chatsFile), dryRun };
}

// Ejecución directa (no al importarlo desde las pruebas).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = leerArgumentos(process.argv.slice(2));
    const resultado = encolarBackfillCerrados({
      file: args.file,
      jids: leerJidsDeFichero(args.chatsFile),
      dryRun: args.dryRun,
    });
    process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`encolar-backfill: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
