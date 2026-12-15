import * as fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

/**
 * Comprobación de integridad de `history.sqlite` antes de importar nada (docs/ux-review, pieza B).
 * Solo lee: abre el fichero en modo lectura y ejecuta `PRAGMA integrity_check`. Nunca borra, renombra
 * ni escribe. Si el fichero está dañado, el llamador no importa y el fichero se conserva tal cual.
 */
export interface IntegrityOutcome {
  ok: boolean;
  /** "ok" cuando pasa; si no, el texto que devuelve SQLite (o el motivo del fallo de apertura). */
  result: string;
}

export function checkHistoryIntegrity(file: string): IntegrityOutcome {
  if (!fs.existsSync(file)) return { ok: false, result: "fichero no encontrado" };
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const values = db
      .prepare("PRAGMA integrity_check")
      .all()
      .map((row) => String(Object.values(row)[0]));
    const ok = values.length === 1 && values[0] === "ok";
    return { ok, result: values.join("; ") };
  } catch (error) {
    return { ok: false, result: error instanceof Error ? error.message : String(error) };
  } finally {
    db?.close();
  }
}
