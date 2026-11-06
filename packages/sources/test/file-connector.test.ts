import { describe, expect, it } from "vitest";
import { INITIAL_FULL_CURSOR, type DataSourcePort, type SourceCursor, type SourceEvent } from "@agency/core";
import {
  ACABADOS_JSON,
  ACABADOS_JSON_FILE,
  FileCatalogConnector,
  MUEBLES_CSV,
  MUEBLES_CSV_FILE,
  type FileReader,
} from "../src";

const memoryFiles = (files: Record<string, string>): FileReader => ({
  async readText(ref) {
    const text = files[ref];
    if (text === undefined) throw new Error("no existe");
    return text;
  },
});

const csvConfig = (over: Record<string, unknown> = {}) => ({
  kind: "csv_upload",
  format: "csv",
  fileRef: MUEBLES_CSV_FILE,
  updatedAtField: "actualizado",
  batchSize: 4,
  ...over,
});

async function collect(it: AsyncIterable<SourceEvent>): Promise<SourceEvent[]> {
  const out: SourceEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

const incremental = (filterFrom: string, offset = 0): SourceCursor => ({
  version: 1,
  mode: "incremental",
  passId: null,
  position: { offset, pageToken: null },
  filterFrom,
  maxSeen: null,
});

describe("FileCatalogConnector (CSV)", () => {
  const connector = new FileCatalogConnector(memoryFiles({ [MUEBLES_CSV_FILE]: MUEBLES_CSV }));

  it("pasada completa: emite filas, filas inválidas como row_error y lotes confirmados", async () => {
    const events = await collect(connector.pull(csvConfig(), null));
    const rows = events.filter((e) => e.kind === "row");
    const errors = events.filter((e) => e.kind === "row_error");
    const batches = events.filter((e) => e.kind === "batch");
    expect(rows).toHaveLength(11);
    expect(errors.map((e) => [e.rowNumber, e.kind === "row_error" ? e.code : ""])).toEqual([[12, "MALFORMED_ROW"]]);
    expect(batches.map((b) => (b.kind === "batch" ? b.position.offset : -1))).toEqual([4, 8, 12]);
  });

  it("conserva el número de fila y el instante de actualización normalizado", async () => {
    const events = await collect(connector.pull(csvConfig(), null));
    const first = events.find((e) => e.kind === "row");
    expect(first).toMatchObject({ kind: "row", rowNumber: 1, sourceUpdatedAt: "2026-02-01T09:00:00.000Z" });
    if (first?.kind === "row") expect(first.raw).toMatchObject({ ref: "MU-001", precio: "450.00" });
  });

  it("incremental: omite las filas no posteriores a la marca y reanuda desde el offset", async () => {
    const all = await collect(connector.pull(csvConfig(), incremental("2026-02-02T00:00:00Z")));
    const kinds = all.filter((e) => e.kind !== "batch").map((e) => e.kind);
    expect(kinds.filter((k) => k === "skip")).toHaveLength(5);
    const resumed = await collect(connector.pull(csvConfig(), incremental("2026-02-02T00:00:00Z", 8)));
    expect(resumed.find((e) => e.kind === "row")).toMatchObject({ rowNumber: 9 });
  });

  it("falla con código claro cuando la configuración o el archivo no sirven", async () => {
    await expect(collect(connector.pull({ kind: "csv_upload", format: "xls", fileRef: "x" }, null))).rejects.toMatchObject({ code: "INVALID_CONFIG" });
    const missing = new FileCatalogConnector(memoryFiles({}));
    await expect(collect(missing.pull(csvConfig(), null))).rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
  });

  it("introspección y healthcheck devuelven columnas y ejemplos", async () => {
    const schema = await connector.introspect(csvConfig());
    expect(schema.ok).toBe(true);
    if (schema.ok) {
      expect(schema.value.columns.map((c) => c.name)).toContain("precio");
      expect(schema.value.columns.find((c) => c.name === "ref")?.example).toBe("MU-001");
      expect(schema.value.rowCount).toBe(12);
    }
    expect(await connector.healthcheck(csvConfig())).toEqual({ ok: true, value: true });
  });

  it("cumple el puerto DataSourcePort (compilación y uso)", async () => {
    const port: DataSourcePort = connector;
    const first = await port.pull(csvConfig(), INITIAL_FULL_CURSOR).next();
    expect(first.done).toBe(false);
  });
});

describe("FileCatalogConnector (JSON)", () => {
  const connector = new FileCatalogConnector(memoryFiles({ [ACABADOS_JSON_FILE]: ACABADOS_JSON }));
  const config = { kind: "csv_upload", format: "json", fileRef: ACABADOS_JSON_FILE, batchSize: 10 };

  it("acepta una lista de objetos y marca las filas que no lo son", async () => {
    const events = await collect(connector.pull(config, null));
    expect(events.filter((e) => e.kind === "row")).toHaveLength(4);
    expect(events.find((e) => e.kind === "row_error")).toMatchObject({ rowNumber: 4, code: "MALFORMED_ROW" });
  });

  it("acepta un objeto con campo items y rechaza JSON que no es lista", async () => {
    const wrapped = new FileCatalogConnector(memoryFiles({ f: JSON.stringify({ items: [{ id: "1" }] }) }));
    const events = await collect(wrapped.pull({ ...config, fileRef: "f" }, null));
    expect(events.filter((e) => e.kind === "row")).toHaveLength(1);
    const bad = new FileCatalogConnector(memoryFiles({ f: '{"x":1}' }));
    await expect(collect(bad.pull({ ...config, fileRef: "f" }, null))).rejects.toMatchObject({ code: "MALFORMED_FILE" });
  });
});
