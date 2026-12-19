/**
 * Encola el recorrido del historial de los chats del grupo B: cerrados sin cursor porque nunca tuvieron ancla entrante,
 * con solo mensajes propios en la base. Su ancla es el mensaje propio más antiguo (id y segundos). Cada chat elegible
 * pasa a `pending` con cursor propio y su backfill encolado; el walk (backfillStep) continúa desde ahí.
 *
 * Regla exacta (ver HistoryStore.ownAnchorCandidates y reopenOwnAnchored):
 *  - elegible: estado `complete`, sin cursor, sin elemento de backfill, y al menos un mensaje o medio, todos salientes.
 *  - ancla: el elemento saliente más antiguo (occurredAt -> segundos), con fromMe verdadero y su id de WhatsApp.
 *  - se escribe solo si el chat sigue cumpliendo lo anterior; repetir la escritura no reabre nada.
 *
 * Uso (desde apps/gateway-baileys), con el gateway parado o reiniciado con esta versión:
 *   pnpm exec tsx scripts/encolar-backfill-propio.ts --db <ruta/history.sqlite> [--dry-run]
 *
 * --dry-run abre la base en solo lectura y no escribe. Imprime un JSON con conteos (sin JIDs ni contenido).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { HistoryStore } from "../src/history/store";

export interface ResultadoEncoladoPropio {
  readonly dryRun: boolean;
  /** Chats del grupo B que cumplen la regla. */
  readonly elegibles: number;
  /** Chats reabiertos de verdad (0 en dry-run). */
  readonly reabiertos: number;
  /** Elegibles por prefijo del id del ancla. Solo conteos. */
  readonly porPrefijo: { readonly "3EB0": number; readonly otro: number };
}

/**
 * Cuenta (dryRun) o reabre (escritura) los chats del grupo B. La condición vive en el store
 * (`ownAnchorCandidates` para contar, `reopenOwnAnchored` para escribir), así que conteo y escritura coinciden.
 */
export function encolarBackfillPropio(opciones: { readonly file: string; readonly dryRun: boolean; readonly now?: number }): ResultadoEncoladoPropio {
  if (!fs.existsSync(opciones.file)) throw new Error(`no existe la base: ${opciones.file}`);
  const store = new HistoryStore(opciones.file, { readOnly: opciones.dryRun });
  try {
    const candidatos = store.ownAnchorCandidates();
    const porPrefijo = { "3EB0": 0, otro: 0 };
    for (const candidato of candidatos) {
      const id = (JSON.parse(candidato.keyJson) as { id?: string }).id ?? "";
      if (id.startsWith("3EB0")) porPrefijo["3EB0"] += 1;
      else porPrefijo.otro += 1;
    }
    if (opciones.dryRun) {
      return { dryRun: true, elegibles: candidatos.length, reabiertos: 0, porPrefijo };
    }
    const now = opciones.now ?? Date.now();
    const reabiertos = candidatos.filter((c) => store.reopenOwnAnchored(c.jid, c.keyJson, c.ts, now)).length;
    return { dryRun: false, elegibles: candidatos.length, reabiertos, porPrefijo };
  } finally {
    store.close();
  }
}

function leerArgumentos(argv: readonly string[]): { file: string; dryRun: boolean } {
  let file: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--db") {
      i += 1;
      const valor = argv[i];
      if (valor === undefined || valor.startsWith("--")) throw new Error("--db necesita un valor");
      file = valor;
    } else {
      throw new Error(`argumento desconocido: ${arg ?? ""}`);
    }
  }
  if (!file) throw new Error("falta --db <ruta a history.sqlite>");
  return { file: path.resolve(file), dryRun };
}

// Ejecución directa (no al importarlo desde las pruebas).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = leerArgumentos(process.argv.slice(2));
    const resultado = encolarBackfillPropio({ file: args.file, dryRun: args.dryRun });
    process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`encolar-backfill-propio: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
