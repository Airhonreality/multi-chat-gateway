import type { SourceCursor, SourceEvent, SourcePosition } from "@agency/core";
import { INITIAL_FULL_CURSOR } from "@agency/core";
import { SourceConnectorError } from "./errors";

/** Una fila ya leída de un origen, antes de decidir si se emite, se omite o es inválida. */
export type ReadRow = { ok: true; raw: Record<string, unknown> } | { ok: false; code: string; message: string };

export function initialCursorOf(cursor: SourceCursor | null): SourceCursor {
  return cursor ?? INITIAL_FULL_CURSOR;
}

/** Marca de actualización de una fila, normalizada a ISO. null si no hay campo; error si no es fecha. */
export function updatedAtOf(raw: Record<string, unknown>, field: string | undefined): { value: string | null } | { error: string } {
  if (field === undefined) return { value: null };
  const value = raw[field];
  if (value === undefined || value === null || value === "") return { value: null };
  if (typeof value !== "string") return { error: `El campo ${field} no es una fecha` };
  const time = Date.parse(value);
  if (Number.isNaN(time)) return { error: `El campo ${field} no es una fecha válida` };
  return { value: new Date(time).toISOString() };
}

export interface EmitOptions {
  rows: ReadRow[];
  cursor: SourceCursor;
  updatedAtField: string | undefined;
  batchSize: number;
}

/** Decide el evento de una fila: inválida, omitida por incremental, o fila para el motor. */
export function classifyRow(
  rowNumber: number,
  entry: ReadRow,
  cursor: SourceCursor,
  updatedAtField: string | undefined,
): SourceEvent {
  if (!entry.ok) return { kind: "row_error", rowNumber, code: entry.code, message: entry.message };
  const updated = updatedAtOf(entry.raw, updatedAtField);
  if ("error" in updated) return { kind: "row_error", rowNumber, code: "INVALID_UPDATED_AT", message: updated.error };
  const filterFrom = cursor.mode === "incremental" ? cursor.filterFrom : null;
  if (filterFrom !== null && updated.value !== null && Date.parse(updated.value) <= Date.parse(filterFrom)) {
    return { kind: "skip", rowNumber, raw: entry.raw };
  }
  return { kind: "row", rowNumber, raw: entry.raw, sourceUpdatedAt: updated.value };
}

export interface EmitOptions {
  rows: ReadRow[];
  cursor: SourceCursor;
  updatedAtField: string | undefined;
  batchSize: number;
}

/**
 * Emite eventos para la lista completa de filas desde `startOffset`, con un lote confirmado cada
 * `batchSize` filas (y al final). Lo usan los conectores de archivo.
 */
export function* emitRows(options: EmitOptions, startOffset: number): Generator<SourceEvent> {
  const { rows, cursor, updatedAtField, batchSize } = options;
  for (let i = startOffset; i < rows.length; i++) {
    yield classifyRow(i + 1, rows[i]!, cursor, updatedAtField);
    if ((i + 1) % batchSize === 0 || i + 1 === rows.length) {
      yield { kind: "batch", position: { offset: i + 1, pageToken: null } satisfies SourcePosition };
    }
  }
}

export function invalidConfig(message: string): SourceConnectorError {
  return new SourceConnectorError("INVALID_CONFIG", message);
}
