import { describe, expect, it } from "vitest";
import { runTool, TOOL_NAMES, type ToolContext } from "../src";
import { CatalogFake, catalogItem, ProjectsFake, DocsFake, PROJECT_ID } from "./ai/fakes";
import { FixedClock, ORG, OTHER_ORG, T0 } from "./fakes";

const ITEM = catalogItem({ id: "ca000000-0000-4000-8000-000000000001", name: "Mesa roble", priceMinor: 120_000n, unit: "pieza", sku: "SKU-0001" });
const ITEM_M2 = catalogItem({ id: "ca000000-0000-4000-8000-000000000002", name: "Tarima", priceMinor: 4_550n, unit: "m2", sku: "SKU-0002" });
const FOREIGN = catalogItem({ id: "ca000000-0000-4000-8000-000000000009", organizationId: OTHER_ORG, name: "Ajena", sku: "SKU-9000" });

function ctxWith(opts: { items?: ReturnType<typeof catalogItem>[]; projectId?: string | null; stale?: boolean } = {}) {
  const catalog = new CatalogFake();
  for (const i of opts.items ?? [ITEM, ITEM_M2, FOREIGN]) catalog.items.set(i.id, i);
  const projects = new ProjectsFake();
  projects.items = [
    { id: PROJECT_ID, organizationId: ORG, name: "Cocina roble", kind: "carpinteria", status: "active", metadata: { dueDate: "2024-07-01" }, createdAt: T0, updatedAt: T0 },
    { id: "90000000-0002-4000-8000-000000000002", organizationId: OTHER_ORG, name: "Ajeno", kind: "otro", status: "active", metadata: {}, createdAt: T0, updatedAt: T0 },
  ];
  const docs = new DocsFake();
  docs.chunks = [{ id: "d1", text: "Plazo de entrega: 15 días laborables.", sourceLocator: "p2" }];
  const ctx: ToolContext = {
    organizationId: ORG,
    projectId: opts.projectId === undefined ? PROJECT_ID : opts.projectId,
    clock: new FixedClock(T0),
    catalog,
    projects,
    documents: docs,
    staleAfterDays: 30,
  };
  return { ctx, catalog };
}

describe("herramientas: alcance y validación de argumentos", () => {
  it("expone exactamente las cinco herramientas del diseño", () => {
    expect([...TOOL_NAMES].sort()).toEqual(["catalog_get", "catalog_search", "docs_search", "project_status", "quote_preview"]);
  });

  it("catalog_search ignora un organizationId inyectado por el modelo y busca en la organización del servidor", async () => {
    const { ctx, catalog } = ctxWith();
    const out = await runTool("catalog_search", { query: "mesa", organizationId: OTHER_ORG }, ctx);
    expect(out.ok).toBe(true);
    expect(catalog.lastSearchOrg).toBe(ORG);
    if (out.ok) expect((out.value.data as { items: unknown[] }).items).toHaveLength(1);
  });

  it("catalog_search rechaza argumentos fuera de esquema sin tocar el repositorio", async () => {
    const { ctx, catalog } = ctxWith();
    const out = await runTool("catalog_search", { query: "" }, ctx);
    expect(out).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
    expect(catalog.lastSearchOrg).toBeNull();
  });

  it("catalog_search no devuelve productos inactivos", async () => {
    const { ctx } = ctxWith({ items: [{ ...ITEM, status: "discontinued" }] });
    const out = await runTool("catalog_search", { query: "mesa" }, ctx);
    expect(out.ok && (out.value.data as { items: unknown[] }).items).toEqual([]);
  });

  it("catalog_get no revela productos de otra organización", async () => {
    const { ctx } = ctxWith();
    expect(await runTool("catalog_get", { id: FOREIGN.id }, ctx)).toMatchObject({ ok: false, code: "CATALOG_ITEM_NOT_FOUND" });
  });

  it("catalog_get devuelve el precio en unidades menores como cifra verificable", async () => {
    const { ctx } = ctxWith();
    const out = await runTool("catalog_get", { id: ITEM.id }, ctx);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.value.figures).toEqual([expect.objectContaining({ kind: "money", amountMinor: 120_000, currency: "EUR" })]);
      expect(out.value.skus).toEqual(["SKU-0001"]);
    }
  });

  it("catalog_get marca fuentes desactualizadas", async () => {
    const old = { ...ITEM, sourceUpdatedAt: new Date(T0.getTime() - 90 * 86_400_000) };
    const { ctx } = ctxWith({ items: [old] });
    const out = await runTool("catalog_get", { id: ITEM.id }, ctx);
    expect(out.ok && out.value.staleSources).toBe(1);
    expect(out.ok && out.value.figures[0]).toMatchObject({ ageDays: 90 });
  });
});

describe("quote_preview: cálculo determinista sin crear cotización", () => {
  it("suma líneas con cantidades fraccionarias y devuelve totales en unidades menores", async () => {
    const { ctx } = ctxWith();
    const out = await runTool(
      "quote_preview",
      { lines: [{ catalogItemId: ITEM.id, quantity: 2 }, { catalogItemId: ITEM_M2.id, quantity: 2.5 }] },
      ctx,
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const data = out.value.data as { subtotalMinor: string; totalMinor: string; currency: string; taxMinor: string };
    // 2 × 120000 + round(2.5 × 4550) = 240000 + 11375
    expect(data.subtotalMinor).toBe("251375");
    expect(data.totalMinor).toBe("251375");
    expect(data.taxMinor).toBe("0");
    expect(data.currency).toBe("EUR");
    expect(out.value.figures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "money", amountMinor: 251_375 }),
        expect.objectContaining({ kind: "quantity", value: 2, unit: "pieza" }),
        expect.objectContaining({ kind: "quantity", value: 2.5, unit: "m2" }),
      ]),
    );
  });

  it("rechaza productos de otra organización", async () => {
    const { ctx } = ctxWith();
    const out = await runTool("quote_preview", { lines: [{ catalogItemId: FOREIGN.id, quantity: 1 }] }, ctx);
    expect(out).toMatchObject({ ok: false, code: "CATALOG_ITEM_NOT_FOUND" });
  });

  it("rechaza productos inactivos", async () => {
    const { ctx } = ctxWith({ items: [{ ...ITEM, status: "discontinued" }] });
    const out = await runTool("quote_preview", { lines: [{ catalogItemId: ITEM.id, quantity: 1 }] }, ctx);
    expect(out).toMatchObject({ ok: false, code: "CATALOG_ITEM_UNAVAILABLE" });
  });

  it("rechaza líneas con monedas distintas", async () => {
    const usd = { ...ITEM_M2, id: "ca000000-0000-4000-8000-000000000003", currency: "USD" };
    const { ctx } = ctxWith({ items: [ITEM, usd] });
    const out = await runTool(
      "quote_preview",
      { lines: [{ catalogItemId: ITEM.id, quantity: 1 }, { catalogItemId: usd.id, quantity: 1 }] },
      ctx,
    );
    expect(out).toMatchObject({ ok: false, code: "CURRENCY_MISMATCH" });
  });

  it("rechaza cantidades no positivas o excesivas", async () => {
    const { ctx } = ctxWith();
    expect((await runTool("quote_preview", { lines: [{ catalogItemId: ITEM.id, quantity: 0 }] }, ctx)).ok).toBe(false);
    expect((await runTool("quote_preview", { lines: [{ catalogItemId: ITEM.id, quantity: 10_001 }] }, ctx)).ok).toBe(false);
  });
});

describe("project_status y docs_search", () => {
  it("project_status usa solo el proyecto del contacto del servidor", async () => {
    const { ctx } = ctxWith({ projectId: PROJECT_ID });
    const out = await runTool("project_status", {}, ctx);
    expect(out.ok && out.value.data).toEqual({
      project: { name: "Cocina roble", kind: "carpinteria", status: "active", dueDate: "2024-07-01" },
    });
  });

  it("project_status no devuelve nada si el contacto no tiene proyecto", async () => {
    const { ctx } = ctxWith({ projectId: null });
    const out = await runTool("project_status", {}, ctx);
    expect(out.ok && out.value.data).toEqual({ project: null });
  });

  it("project_status no acepta argumentos extra", async () => {
    const { ctx } = ctxWith();
    expect(await runTool("project_status", { projectId: "90000000-0002-4000-8000-000000000002" }, ctx)).toMatchObject({ ok: false });
  });

  it("docs_search extrae las cifras de los fragmentos para el validador", async () => {
    const { ctx } = ctxWith();
    const out = await runTool("docs_search", { query: "plazo" }, ctx);
    expect(out.ok && out.value.figures).toEqual([expect.objectContaining({ kind: "quantity", value: 15, unit: "dia", commitment: true })]);
  });
});
