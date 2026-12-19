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
 * Lotes (orden ascendente por id de chat):
 *  - --limite N: solo los N primeros elegibles (después de --desde).
 *  - --desde <id_chat>: solo los elegibles con id estrictamente mayor. Para el siguiente lote, usar el ultimoId del anterior.
 *
 * Uso (desde apps/gateway-baileys), con el gateway parado o reiniciado con esta versión:
 *   pnpm exec tsx scripts/encolar-backfill-propio.ts --db <ruta/history.sqlite> [--limite N] [--desde <id_chat>] [--dry-run]
 *
 * --dry-run abre la base en solo lectura y no escribe. Imprime un JSON con conteos y el último id del lote.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { HistoryStore } from "../src/history/store";

export interface OpcionesEncoladoPropio {
  readonly file: string;
  readonly dryRun: boolean;
  readonly now?: number;
  /** Máximo de chats en este lote. Sin valor, el lote es todo lo elegible después de `desde`. */
  readonly limite?: number | undefined;
  /** Id de chat después del cual empieza el lote (exclusivo). */
  readonly desde?: string | undefined;
}

export interface ResultadoEncoladoPropio {
  readonly dryRun: boolean;
  /** Total de chats del grupo B que cumplen la regla, sin contar lotes ni --desde. */
  readonly elegibles: number;
  /** Chats del lote (los que se reabren, o se reabrirían en dry-run). */
  readonly lote: number;
  /** Chats reabiertos de verdad (0 en dry-run). */
  readonly reabiertos: number;
  /** Id del último chat del lote: es el --desde del siguiente. Null si el lote está vacío. */
  readonly ultimoId: string | null;
  /** Lote por prefijo del id del ancla. Solo conteos. */
  readonly porPrefijo: { readonly "3EB0": number; readonly otro: number };
}

/**
 * Cuenta (dryRun) o reabre (escritura) los chats del grupo B del lote. La condición vive en el store
 * (`ownAnchorCandidates` para contar, `reopenOwnAnchored` para escribir), así que conteo y escritura coinciden.
 */
export function encolarBackfillPropio(opciones: OpcionesEncoladoPropio): ResultadoEncoladoPropio {
  if (!fs.existsSync(opciones.file)) throw new Error(`no existe la base: ${opciones.file}`);
  if (opciones.limite !== undefined && (!Number.isInteger(opciones.limite) || opciones.limite < 1)) {
    throw new Error("--limite debe ser un entero mayor que 0");
  }
  if (opciones.desde !== undefined && !opciones.desde.includes("@")) {
    throw new Error("--desde debe ser un id de chat (p. ej. 123@s.whatsapp.net)");
  }
  const store = new HistoryStore(opciones.file, { readOnly: opciones.dryRun });
  try {
    const todos = store.ownAnchorCandidates();
    const desde = opciones.desde;
    const despues = desde === undefined ? todos : todos.filter((c) => c.jid > desde);
    const lote = opciones.limite === undefined ? despues : despues.slice(0, opciones.limite);
    const porPrefijo = { "3EB0": 0, otro: 0 };
    for (const candidato of lote) {
      const id = (JSON.parse(candidato.keyJson) as { id?: string }).id ?? "";
      if (id.startsWith("3EB0")) porPrefijo["3EB0"] += 1;
      else porPrefijo.otro += 1;
    }
    const ultimo = lote.at(-1);
    const ultimoId = ultimo ? ultimo.jid : null;
    if (opciones.dryRun) {
      return { dryRun: true, elegibles: todos.length, lote: lote.length, reabiertos: 0, ultimoId, porPrefijo };
    }
    const now = opciones.now ?? Date.now();
    const reabiertos = lote.filter((c) => store.reopenOwnAnchored(c.jid, c.keyJson, c.ts, now)).length;
    return { dryRun: false, elegibles: todos.length, lote: lote.length, reabiertos, ultimoId, porPrefijo };
  } finally {
    store.close();
  }
}

export interface ArgumentosPropio {
  readonly file: string;
  readonly dryRun: boolean;
  readonly limite?: number | undefined;
  readonly desde?: string | undefined;
}

/** Lee los argumentos de línea de órdenes. Lanza un error con el motivo si alguno no es válido. */
export function leerArgumentosPropio(argv: readonly string[]): ArgumentosPropio {
  let file: string | undefined;
  let dryRun = false;
  let limite: number | undefined;
  let desde: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--db" || arg === "--limite" || arg === "--desde") {
      i += 1;
      const valor = argv[i];
      if (valor === undefined || valor.startsWith("--")) throw new Error(`${arg} necesita un valor`);
      if (arg === "--db") {
        file = valor;
      } else if (arg === "--limite") {
        if (!/^[1-9][0-9]*$/.test(valor)) throw new Error("--limite debe ser un entero mayor que 0");
        limite = Number(valor);
      } else {
        if (!valor.includes("@")) throw new Error("--desde debe ser un id de chat (p. ej. 123@s.whatsapp.net)");
        desde = valor;
      }
    } else {
      throw new Error(`argumento desconocido: ${arg ?? ""}`);
    }
  }
  if (!file) throw new Error("falta --db <ruta a history.sqlite>");
  return { file: path.resolve(file), dryRun, limite, desde };
}

// Ejecución directa (no al importarlo desde las pruebas).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = leerArgumentosPropio(process.argv.slice(2));
    const resultado = encolarBackfillPropio(args);
    process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`encolar-backfill-propio: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
