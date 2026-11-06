import { z } from "zod";
import { type DataSourcePort, type Result, type SourceConnector, type SourceCursor, type SourceEvent } from "@agency/core";
import { SourceConnectorError } from "./errors";
import { parseCsv } from "./csv";
import { emitRows, initialCursorOf, invalidConfig, type ReadRow } from "./rows";

/**
 * Conector de archivo (`csv_upload`): CSV o JSON cargado por el operador. El contenido llega
 * por `FileReader`, así las pruebas usan fixtures y producción un almacenamiento de archivos.
 */
export const FileSourceConfigSchema = z
  .object({
    kind: z.literal("csv_upload"),
    format: z.enum(["csv", "json"]),
    fileRef: z.string().min(1).max(200),
    delimiter: z.enum([",", ";"]).default(","),
    updatedAtField: z.string().min(1).max(120).optional(),
    batchSize: z.number().int().min(1).max(1000).default(100),
  })
  .strict();

export type FileSourceConfig = z.output<typeof FileSourceConfigSchema>;

export interface FileReader {
  readText(fileRef: string): Promise<string>;
}

export interface FileIntrospection {
  format: "csv" | "json";
  columns: Array<{ name: string; example: string | null }>;
  rowCount: number;
}

function parseConfig(config: unknown): FileSourceConfig {
  const parsed = FileSourceConfigSchema.safeParse(config);
  if (!parsed.success) throw invalidConfig(parsed.error.issues.map((i) => i.message).join("; "));
  return parsed.data;
}

function jsonItems(text: string): Array<Record<string, unknown> | null> {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new SourceConnectorError("MALFORMED_FILE", "El archivo JSON no se puede leer");
  }
  const items = Array.isArray(body)
    ? body
    : body !== null && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)
      ? (body as { items: unknown[] }).items
      : null;
  if (items === null) throw new SourceConnectorError("MALFORMED_FILE", "El JSON debe ser una lista o tener un campo items");
  return items.map((item) => (item !== null && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : null));
}

function readRows(text: string, cfg: FileSourceConfig): ReadRow[] {
  if (cfg.format === "json") {
    return jsonItems(text).map((raw, index) =>
      raw === null
        ? { ok: false, code: "MALFORMED_ROW", message: `Fila ${index + 1}: no es un objeto` }
        : { ok: true, raw },
    );
  }
  const table = parseCsv(text, cfg.delimiter);
  return table.records.map((cells, index): ReadRow => {
    if (cells.length !== table.header.length) {
      return {
        ok: false,
        code: "MALFORMED_ROW",
        message: `Fila ${index + 1}: ${cells.length} columnas, se esperaban ${table.header.length}`,
      };
    }
    const raw: Record<string, unknown> = {};
    table.header.forEach((name, col) => {
      raw[name] = cells[col];
    });
    return { ok: true, raw };
  });
}

export class FileCatalogConnector implements DataSourcePort, SourceConnector {
  readonly kind = "csv_upload";

  constructor(private readonly files: FileReader) {}

  private async load(config: unknown): Promise<{ cfg: FileSourceConfig; text: string }> {
    const cfg = parseConfig(config);
    let text: string;
    try {
      text = await this.files.readText(cfg.fileRef);
    } catch {
      throw new SourceConnectorError("FILE_UNAVAILABLE", `No se puede leer el archivo ${cfg.fileRef}`);
    }
    return { cfg, text };
  }

  async introspect(config: unknown): Promise<Result<FileIntrospection, { code: string; message: string }>> {
    try {
      const { cfg, text } = await this.load(config);
      const rows = readRows(text, cfg);
      if (cfg.format === "json") {
        const first = rows.find((r) => r.ok);
        const keys = first?.ok ? Object.keys(first.raw) : [];
        return { ok: true, value: { format: "json", rowCount: rows.length, columns: keys.map((name) => ({ name, example: null })) } };
      }
      const table = parseCsv(text, cfg.delimiter);
      const columns = table.header.map((name, col) => {
        const sample = table.records.map((r) => r[col]?.trim() ?? "").find((v) => v !== "");
        return { name, example: sample ?? null };
      });
      return { ok: true, value: { format: "csv", rowCount: table.records.length, columns } };
    } catch (error) {
      return { ok: false, error: toError(error) };
    }
  }

  async healthcheck(config: unknown): Promise<Result<true, { code: string; message: string }>> {
    try {
      await this.load(config);
      return { ok: true, value: true };
    } catch (error) {
      return { ok: false, error: toError(error) };
    }
  }

  async *pull(config: unknown, cursor: SourceCursor | null): AsyncIterable<SourceEvent> {
    const { cfg, text } = await this.load(config);
    const rows = readRows(text, cfg);
    const state = initialCursorOf(cursor);
    yield* emitRows(
      { rows, cursor: state, updatedAtField: cfg.updatedAtField, batchSize: cfg.batchSize },
      state.position.offset,
    );
  }
}

function toError(error: unknown): { code: string; message: string } {
  if (error instanceof SourceConnectorError) return { code: error.code, message: error.message };
  return { code: "CONNECTOR_FAILED", message: error instanceof Error ? error.message : String(error) };
}
