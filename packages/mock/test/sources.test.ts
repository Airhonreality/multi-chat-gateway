import { describe, expect, it } from "vitest";
import { issueQuote, REFERENCE_PRICING_POLICY, type CatalogItem, type SyncSummary } from "@agency/core";
import { MUEBLES_CSV_FILE, MUEBLES_CSV_PRICE_CHANGE } from "@agency/sources";
import { MockContainer } from "../src/container";
import { CONVERSATIONS, ORG_CARPINTERIA } from "../src/fixtures";
import { MOCK_REST_BASE_URL, SOURCE_IDS, reindexMockCatalog, runMockSourceSync, searchMockCatalog, sourceRuntimeOf } from "../src/sources";

async function containerWithFixtures(): Promise<MockContainer> {
  const c = new MockContainer();
  await c.seedFixtures();
  return c;
}

async function sync(c: MockContainer, sourceId: string, forceFull = false): Promise<SyncSummary> {
  const r = await runMockSourceSync(c, { sourceId, ...(forceFull ? { forceFull: true } : {}) });
  if (!r.ok) throw new Error(`sync falló: ${r.error.code}`);
  return r.value;
}

async function sourceItem(c: MockContainer, externalId: string, sourceId = SOURCE_IDS.muebles): Promise<CatalogItem | undefined> {
  const items = await c.catalog.search(ORG_CARPINTERIA.id, "", 10_000);
  return items.find((i) => i.dataSourceId === sourceId && i.externalId === externalId);
}

describe("E10 mock: sincronización completa e incremental con fixtures", () => {
  it("CSV completo: 7 válidas y 5 filas inválidas registradas; la pasada llega al final", async () => {
    const c = await containerWithFixtures();
    const s = await sync(c, SOURCE_IDS.muebles);
    expect(s.mode).toBe("full");
    expect(s.ok).toBe(7);
    expect(s.invalid).toBe(5);
    expect(s.status).toBe("partial");
    expect(s.errors.map((e) => e.code).sort()).toEqual(
      ["DUPLICATE_EXTERNAL_ID", "INVALID_PRICE", "MALFORMED_ROW", "MISSING_FIELD", "UNSUPPORTED_CURRENCY"].sort(),
    );
    expect(s.fatal).toBeNull();
    expect((await sourceItem(c, "MU-006"))?.name).toBe("Mesa auxiliar");
    expect((await sourceItem(c, "MU-007"))?.status).toBe("draft");
  });

  it("repetir la completa sin cambios no escribe nada", async () => {
    const c = await containerWithFixtures();
    await sync(c, SOURCE_IDS.muebles);
    const again = await sync(c, SOURCE_IDS.muebles, true);
    expect(again.ok).toBe(0);
    expect(again.omitted).toBe(7);
    expect(again.invalid).toBe(5);
  });

  it("incremental tras la completa: sin cambios nuevos no escribe; el duplicado sigue marcado y no sobrescribe", async () => {
    const c = await containerWithFixtures();
    await sync(c, SOURCE_IDS.muebles);
    const inc = await sync(c, SOURCE_IDS.muebles);
    expect(inc.mode).toBe("incremental");
    expect(inc.ok).toBe(0);
    expect(inc.discontinued).toBe(0);
    expect(inc.errors.map((e) => e.code)).toContain("DUPLICATE_EXTERNAL_ID");
    expect((await sourceItem(c, "MU-010"))?.name).toBe("Tarima maciza");
  });

  it("JSON de acabados: filas no objeto y precio inválido no detienen la pasada", async () => {
    const c = await containerWithFixtures();
    const s = await sync(c, SOURCE_IDS.acabados);
    expect(s.ok).toBe(3);
    expect(s.invalid).toBe(2);
    expect(s.errors.map((e) => e.code)).toEqual(["INVALID_PRICE", "MALFORMED_ROW"]);
    expect((await sourceItem(c, "AC-4", SOURCE_IDS.acabados))?.status).toBe("discontinued");
    expect((await sourceItem(c, "AC-2", SOURCE_IDS.acabados))?.priceMinor).toBe(1490n);
  });

  it("API REST simulada: paginación completa, precio inválido registrado y cambio incremental por marca", async () => {
    const c = await containerWithFixtures();
    const runtime = sourceRuntimeOf(c);
    const s = await sync(c, SOURCE_IDS.proveedor);
    expect(runtime.rest.calls).toHaveLength(3);
    expect(runtime.rest.calls[0]).toContain(`${MOCK_REST_BASE_URL}/v1/productos`);
    expect(s.ok).toBe(4);
    expect(s.invalid).toBe(1);
    expect((await sourceItem(c, "PV-1", SOURCE_IDS.proveedor))?.priceMinor).toBe(12050n);

    runtime.restRecords[0] = { ...runtime.restRecords[0]!, price: 130, updated_at: "2026-02-10T00:00:00Z" };
    const callsBefore = runtime.rest.calls.length;
    const inc = await sync(c, SOURCE_IDS.proveedor);
    expect(inc.mode).toBe("incremental");
    expect(inc.ok).toBe(1);
    expect(runtime.rest.calls.length - callsBefore).toBe(1);
    expect(runtime.rest.calls.at(-1)).toContain("updated_since=");
    expect((await sourceItem(c, "PV-1", SOURCE_IDS.proveedor))?.priceMinor).toBe(13000n);
  });

  it("fallo transitorio de la API: la fuente queda en error y la siguiente sincronización reanuda sin duplicados", async () => {
    const c = await containerWithFixtures();
    const runtime = sourceRuntimeOf(c);
    // La segunda llamada de la pasada (segunda página) responde 503 una sola vez.
    runtime.restOptions.failOnCall.push({ call: runtime.rest.calls.length + 2, status: 503 });
    const first = await sync(c, SOURCE_IDS.proveedor);
    expect(first.status).toBe("error");
    expect(first.fatal).toMatchObject({ code: "UPSTREAM_UNAVAILABLE", retryable: true });
    expect(await sourceItem(c, "PV-5", SOURCE_IDS.proveedor)).toBeUndefined();

    const second = await sync(c, SOURCE_IDS.proveedor);
    expect(second.status).toBe("partial");
    expect(second.errors.map((e) => e.code)).toEqual(["INVALID_PRICE"]);
    expect(await sourceItem(c, "PV-5", SOURCE_IDS.proveedor)).toBeDefined();
  });

  it("fuente inexistente devuelve NOT_FOUND", async () => {
    const c = await containerWithFixtures();
    const r = await runMockSourceSync(c, { sourceId: "5e000000-0000-4000-8000-0000000000ff" });
    expect(r).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("una fila inválida no impide escribir las filas buenas que vienen después", async () => {
    const c = await containerWithFixtures();
    await sync(c, SOURCE_IDS.muebles);
    expect(await sourceItem(c, "MU-004")).toBeDefined();
    expect(await sourceItem(c, "MU-009")).toBeDefined();
    expect(await sourceItem(c, "MU-003")).toBeUndefined();
  });
});

describe("E10 mock: cambiar un precio en la fuente no altera cotizaciones emitidas", () => {
  it("la cotización conserva el precio del momento de emitir aunque la sincronización lo cambie", async () => {
    const c = await containerWithFixtures();
    await sync(c, SOURCE_IDS.muebles);
    const mesa = await sourceItem(c, "MU-001");
    expect(mesa?.priceMinor).toBe(45_000n);
    const conversationId = CONVERSATIONS.find((x) => x.contactId)?.id ?? "";

    const issued = await issueQuote(
      {
        organizationId: ORG_CARPINTERIA.id,
        conversationId,
        lines: [{ catalogItemId: mesa!.id, quantity: 2 }],
        validUntil: null,
        actorMembershipId: null,
      },
      {
        conversations: c.conversations,
        contacts: c.contacts,
        catalog: c.catalog,
        quotes: c.quotes,
        pricing: { policyFor: async () => REFERENCE_PRICING_POLICY },
        clock: c.clock,
        ids: c.ids,
      },
    );
    if (!issued.ok) throw new Error(issued.error.message);
    const quoteId = issued.value.quote.id;
    const totalBefore = issued.value.quote.totalMinor;

    // La fuente sube el precio de la mesa y la sincronización completa lo escribe en el catálogo.
    sourceRuntimeOf(c).files.set(MUEBLES_CSV_FILE, MUEBLES_CSV_PRICE_CHANGE);
    const s = await sync(c, SOURCE_IDS.muebles, true);
    expect(s.ok).toBe(1);
    expect((await sourceItem(c, "MU-001"))?.priceMinor).toBe(52_000n);

    const stored = await c.quotes.findById(quoteId, ORG_CARPINTERIA.id);
    expect(stored?.lines[0]?.unitPriceMinor).toBe(45_000n);
    expect(stored?.lines[0]?.lineTotalMinor).toBe(90_000n);
    expect(stored?.totalMinor).toBe(totalBefore);
  });
});

describe("E10 mock: búsqueda estructurada y vectorial sobre el catálogo sincronizado", () => {
  it("filtra por categoría y precio sobre lo sincronizado", async () => {
    const c = await containerWithFixtures();
    await sync(c, SOURCE_IDS.muebles);
    const r = await searchMockCatalog(c, { category: "Mesas", maxPriceMinor: 50_000n });
    expect(r.items.map((i) => i.externalId)).toEqual(["MU-006", "MU-001"]);
  });

  it("la búsqueda vectorial encuentra el producto por términos del nombre tras reindexar", async () => {
    const c = await containerWithFixtures();
    await sync(c, SOURCE_IDS.muebles);
    const count = await reindexMockCatalog(c);
    expect(count).toBe(106); // 100 ítems de fixture + 6 activos sincronizados (MU-007 está en borrador)
    const mesa = await sourceItem(c, "MU-001");
    const hits = await sourceRuntimeOf(c).vectorIndex.query("mesa roble", 3);
    expect(hits[0]?.id).toBe(mesa?.id);
  });
});
