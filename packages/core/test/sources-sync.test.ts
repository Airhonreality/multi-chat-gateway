import { describe, expect, it } from "vitest";
import { runSourceSync, type RunSourceSyncDeps, type SyncSummary } from "../src";
import { ArrayConnector, DS, FixedClock, MemSourceCatalog, MemSourceStore, ORG, SeqIds, dataSource, type RawRow } from "./sources-fakes";

const ROWS: RawRow[] = [
  { ref: "A", nombre: "Mesa", precio: "100", sku: "A-1", updated: "2026-02-01T00:00:00Z" },
  { ref: "B", nombre: "Silla", precio: "50,5", sku: "B-1", updated: "2026-02-02T00:00:00Z" },
  { ref: "C", nombre: "Banco", precio: "abc", sku: "C-1", updated: "2026-02-03T00:00:00Z" },
  { ref: "D", nombre: "Armario", precio: "300", sku: "D-1", updated: "2026-02-04T00:00:00Z" },
  { ref: "E", nombre: null, precio: "10", sku: "E-1", updated: "2026-02-05T00:00:00Z" },
];

function setup(rows: RawRow[] = ROWS) {
  const store = new MemSourceStore([dataSource({ status: "active" })]);
  const catalog = new MemSourceCatalog();
  const connector = new ArrayConnector();
  connector.rows = rows.map((r) => ({ ...r }));
  const deps: RunSourceSyncDeps = {
    store,
    catalog,
    connectors: { test_rows: connector },
    clock: new FixedClock(),
    ids: new SeqIds(),
  };
  const run = async (input: { forceFull?: boolean } = {}): Promise<SyncSummary> => {
    const r = await runSourceSync({ organizationId: ORG, dataSourceId: DS, ...input }, deps);
    if (!r.ok) throw new Error(`sync falló: ${r.error.code}`);
    return r.value;
  };
  return { store, catalog, connector, deps, run };
}

describe("runSourceSync: sincronización completa", () => {
  it("una fila inválida no detiene la pasada y el resumen cuenta ok, inválidas y omitidas", async () => {
    const { catalog, run } = setup();
    const s = await run();
    expect(s.mode).toBe("full");
    expect(s.ok).toBe(3);
    expect(s.invalid).toBe(2);
    expect(s.omitted).toBe(0);
    expect(s.status).toBe("partial");
    expect(s.errors.map((e) => [e.rowNumber, e.code])).toEqual([
      [3, "INVALID_PRICE"],
      [5, "MISSING_FIELD"],
    ]);
    expect([...catalog.items.values()].map((i) => i.externalId).sort()).toEqual(["A", "B", "D"]);
    expect(catalog.items.size).toBe(3);
  });

  it("guarda el precio en unidades menores (50,5 -> 5050)", async () => {
    const { catalog, run } = setup();
    await run();
    const silla = [...catalog.items.values()].find((i) => i.externalId === "B");
    expect(silla?.priceMinor).toBe(5050n);
    expect(silla?.currency).toBe("EUR");
  });

  it("repetir sin cambios no escribe: todo es omitido", async () => {
    const { run } = setup();
    await run();
    const again = await run({ forceFull: true });
    expect(again.ok).toBe(0);
    expect(again.omitted).toBe(3);
    expect(again.invalid).toBe(2);
    expect(again.discontinued).toBe(0);
  });

  it("un cambio de precio en la fuente se escribe y se refleja en el catálogo", async () => {
    const { catalog, connector, run } = setup();
    await run();
    connector.rows[0] = { ...connector.rows[0]!, precio: "120" };
    const s = await run({ forceFull: true });
    expect(s.ok).toBe(1);
    const mesa = [...catalog.items.values()].find((i) => i.externalId === "A");
    expect(mesa?.priceMinor).toBe(12000n);
  });

  it("un ítem que la pasada completa no encuentra pasa a discontinued y no se borra", async () => {
    const { catalog, connector, run } = setup();
    await run();
    connector.rows = connector.rows.filter((r) => r.ref !== "D");
    const s = await run({ forceFull: true });
    expect(s.discontinued).toBe(1);
    const armario = [...catalog.items.values()].find((i) => i.externalId === "D");
    expect(armario?.status).toBe("discontinued");
    expect(catalog.items.size).toBe(3);
  });

  it("reaparecer tras descatalogarse vuelve a activarse", async () => {
    const { catalog, connector, run } = setup();
    await run();
    const original = connector.rows;
    connector.rows = original.filter((r) => r.ref !== "D");
    await run({ forceFull: true });
    connector.rows = original;
    const s = await run({ forceFull: true });
    expect(s.ok).toBe(1);
    const armario = [...catalog.items.values()].find((i) => i.externalId === "D");
    expect(armario?.status).toBe("active");
  });

  it("una fila que pasa a inválida no hace descatalogar el ítem existente", async () => {
    const { catalog, connector, run } = setup();
    await run();
    connector.rows[0] = { ...connector.rows[0]!, precio: "no es precio" };
    const s = await run({ forceFull: true });
    expect(s.discontinued).toBe(0);
    const mesa = [...catalog.items.values()].find((i) => i.externalId === "A");
    expect(mesa?.status).toBe("active");
    expect(mesa?.priceMinor).toBe(10000n);
  });

  it("un identificador repetido en la fuente: la primera gana y la segunda es error por fila", async () => {
    const { catalog, run } = setup([
      { ref: "X", nombre: "Primera", precio: "1", updated: "2026-02-01T00:00:00Z" },
      { ref: "X", nombre: "Segunda", precio: "2", updated: "2026-02-02T00:00:00Z" },
    ]);
    const s = await run();
    expect(s.errors).toEqual([expect.objectContaining({ rowNumber: 2, code: "DUPLICATE_EXTERNAL_ID" })]);
    const x = [...catalog.items.values()].find((i) => i.externalId === "X");
    expect(x?.name).toBe("Primera");
  });
});

describe("runSourceSync: incremental y reanudación", () => {
  it("la incremental solo procesa filas posteriores a la última marca", async () => {
    const { connector, run } = setup();
    await run();
    connector.rows.push({ ref: "F", nombre: "Lámpara", precio: "9", updated: "2026-03-01T00:00:00Z" });
    const s = await run();
    expect(s.mode).toBe("incremental");
    expect(s.ok).toBe(1);
    expect(s.omitted).toBe(5);
    expect(s.discontinued).toBe(0);
  });

  it("en incremental, un duplicado frente a una fila omitida se detecta y no sobrescribe el ítem válido", async () => {
    const { catalog, connector, run } = setup([{ ref: "X", nombre: "Primera", precio: "1", updated: "2026-02-01T00:00:00Z" }]);
    await run();
    connector.rows.push({ ref: "X", nombre: "Segunda", precio: "2", updated: "2026-02-05T00:00:00Z" });
    const s = await run();
    expect(s.errors.map((e) => [e.rowNumber, e.code])).toEqual([[2, "DUPLICATE_EXTERNAL_ID"]]);
    expect(s.ok).toBe(0);
    expect([...catalog.items.values()].find((i) => i.externalId === "X")?.name).toBe("Primera");
  });

  it("la incremental no descatalogan lo que no aparece en el lote", async () => {
    const { catalog, connector, run } = setup();
    await run();
    connector.rows = connector.rows.slice(0, 1);
    const s = await run();
    expect(s.discontinued).toBe(0);
    expect(catalog.items.size).toBe(3);
  });

  it("un fallo a mitad reanuda desde el último lote confirmado, sin duplicados ni reescrituras", async () => {
    const { catalog, connector, store, run } = setup();
    connector.failAtIndex = 3;
    const first = await run();
    expect(first.status).toBe("error");
    expect(first.fatal).toMatchObject({ code: "NETWORK", retryable: true });
    expect(store.sources.get(DS)?.status).toBe("error");
    const saved = store.sources.get(DS)?.cursor;
    expect(saved?.position.offset).toBe(2);
    expect(catalog.items.size).toBe(2);

    const second = await run();
    expect(second.status).toBe("partial");
    expect(second.mode).toBe("full");
    expect(connector.pulls[1]?.position.offset).toBe(2);
    expect(second.errors.map((e) => e.code)).toEqual(["INVALID_PRICE", "MISSING_FIELD"]);
    expect(second.errors.some((e) => e.code === "DUPLICATE_EXTERNAL_ID")).toBe(false);
    expect(second.discontinued).toBe(0);
    expect(catalog.items.size).toBe(3);
    expect(store.sources.get(DS)?.status).toBe("active");
  });
});

describe("runSourceSync: errores de configuración", () => {
  it("rechaza fuentes inexistentes, pausadas, sin mapeo o sin conector", async () => {
    const store = new MemSourceStore([
      dataSource({ status: "paused" }),
      dataSource({ id: "5e000000-0000-4000-8000-000000000002", status: "active", mapping: null }),
      dataSource({ id: "5e000000-0000-4000-8000-000000000003", status: "active", kind: "desconocido" }),
    ]);
    const deps: RunSourceSyncDeps = {
      store,
      catalog: new MemSourceCatalog(),
      connectors: { test_rows: new ArrayConnector() },
      clock: new FixedClock(),
      ids: new SeqIds(),
    };
    const run = (id: string) => runSourceSync({ organizationId: ORG, dataSourceId: id }, deps);
    expect(await run(DS)).toMatchObject({ ok: false, error: { code: "SOURCE_PAUSED" } });
    expect(await run("5e000000-0000-4000-8000-000000000002")).toMatchObject({ ok: false, error: { code: "NO_MAPPING" } });
    expect(await run("5e000000-0000-4000-8000-000000000003")).toMatchObject({ ok: false, error: { code: "CONNECTOR_UNAVAILABLE" } });
    expect(await run("5e000000-0000-4000-8000-0000000000ff")).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});
