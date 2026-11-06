import { describe, expect, it } from "vitest";
import {
  REFERENCE_PRICING_POLICY,
  issueQuote,
  type CatalogItem,
  type Conversation,
  type Contact,
  type IssueQuoteDeps,
  type Quote,
} from "../src";
import { FixedClock, ORG, SequentialIds, newConversation } from "./fakes";

const CONTACT = "c0000000-0000-4000-8000-000000000001";
const MESA = "d0000000-0000-4000-8000-000000000001";
const SILLA = "d0000000-0000-4000-8000-000000000002";

function product(id: string, over: Partial<CatalogItem> = {}): CatalogItem {
  return {
    id,
    organizationId: ORG,
    dataSourceId: "5e000000-0000-4000-8000-000000000001",
    externalId: `EXT-${id}`,
    sku: `SKU-${id.slice(-2)}`,
    name: id === MESA ? "Mesa de roble" : "Silla nórdica",
    description: id === MESA ? "Roble macizo 120 cm" : "Asiento de haya",
    category: "Mesas",
    unit: "pieza",
    priceMinor: 45_000n,
    currency: "EUR",
    attributes: {},
    status: "active",
    sourceUpdatedAt: null,
    contentHash: "h1",
    updatedAt: new Date("2026-03-01T00:00:00Z"),
    ...over,
  };
}

/** Repositorios en memoria con copia por valor (como el adaptador real: lo guardado no es una referencia). */
function harness(catalog: CatalogItem[]) {
  const items = new Map(catalog.map((c) => [c.id, c]));
  const quotes = new Map<string, Quote>();
  const conv: Conversation = newConversation({ contactId: CONTACT });
  const contact: Contact = {
    id: CONTACT,
    organizationId: ORG,
    projectId: null,
    displayName: "Cliente",
    createdAt: new Date(0),
    updatedAt: new Date(0),
  } as unknown as Contact;
  const deps: IssueQuoteDeps = {
    conversations: { findById: async () => ({ ...conv }) } as unknown as IssueQuoteDeps["conversations"],
    contacts: { findById: async () => ({ ...contact }) } as unknown as IssueQuoteDeps["contacts"],
    catalog: {
      getById: async (id: string) => {
        const c = items.get(id);
        return c ? { ...c } : null;
      },
      search: async () => [],
      upsert: async (c: Omit<CatalogItem, "updatedAt">) => {
        items.set(c.id, { ...c, updatedAt: new Date() });
      },
    },
    quotes: {
      save: async (q: Quote) => {
        quotes.set(q.id, structuredClone(q));
      },
      findById: async (id: string) => {
        const q = quotes.get(id);
        return q ? structuredClone(q) : null;
      },
    },
    pricing: { policyFor: async () => REFERENCE_PRICING_POLICY },
    clock: new FixedClock(),
    ids: new SequentialIds(),
  };
  return { items, quotes, deps };
}

describe("issueQuote: líneas congeladas", () => {
  it("copia precio, descripción y SKU del catálogo en el momento de emitir", async () => {
    const h = harness([product(MESA)]);
    const r = await issueQuote(
      { organizationId: ORG, conversationId: "a0000000-0000-4000-8000-000000000001", lines: [{ catalogItemId: MESA, quantity: 2 }], validUntil: null, actorMembershipId: null },
      h.deps,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [line] = r.value.quote.lines;
    expect(line).toMatchObject({ name: "Mesa de roble", description: "Roble macizo 120 cm", sku: "SKU-01", unitPriceMinor: 45_000n, quantity: 2, lineTotalMinor: 90_000n, discountBp: 0 });
    expect(r.value.quote.subtotalMinor).toBe(90_000n);
    expect(r.value.quote.taxMinor).toBe(18_900n);
    expect(r.value.quote.totalMinor).toBe(108_900n);
    expect(r.value.quote.status).toBe("draft");
  });

  it("PRUEBA DE LA PUERTA: cambiar el precio en el catálogo (fuente) no altera la cotización emitida", async () => {
    const h = harness([product(MESA)]);
    const issued = await issueQuote(
      { organizationId: ORG, conversationId: "a0000000-0000-4000-8000-000000000001", lines: [{ catalogItemId: MESA, quantity: 1 }], validUntil: null, actorMembershipId: null },
      h.deps,
    );
    if (!issued.ok) throw new Error(issued.error.message);
    const quoteId = issued.value.quote.id;

    // La fuente sube el precio y cambia la descripción; la sincronización escribe en el catálogo.
    await h.deps.catalog.upsert({ ...product(MESA), priceMinor: 99_000n, description: "Cambiada en la fuente", name: "Mesa renovada", contentHash: "h2" });

    const stored = await h.deps.quotes.findById(quoteId, ORG);
    expect(stored?.lines[0]).toMatchObject({ unitPriceMinor: 45_000n, lineTotalMinor: 45_000n, name: "Mesa de roble" });
    expect((stored?.lines[0] as { description?: string | null }).description).toBe("Roble macizo 120 cm");
    expect(stored?.totalMinor).toBe(issued.value.quote.totalMinor);

    // Una cotización nueva sí usa el precio vigente.
    const next = await issueQuote(
      { organizationId: ORG, conversationId: "a0000000-0000-4000-8000-000000000001", lines: [{ catalogItemId: MESA, quantity: 1 }], validUntil: null, actorMembershipId: null },
      h.deps,
    );
    expect(next.ok && next.value.quote.lines[0]?.unitPriceMinor).toBe(99_000n);
  });

  it("la línea congelada no cambia aunque el ítem se descatalogue después", async () => {
    const h = harness([product(MESA), product(SILLA)]);
    const issued = await issueQuote(
      { organizationId: ORG, conversationId: "a0000000-0000-4000-8000-000000000001", lines: [{ catalogItemId: SILLA, quantity: 4 }], validUntil: null, actorMembershipId: null },
      h.deps,
    );
    if (!issued.ok) throw new Error(issued.error.message);
    await h.deps.catalog.upsert({ ...product(SILLA), status: "discontinued", contentHash: "h3" });
    const stored = await h.deps.quotes.findById(issued.value.quote.id, ORG);
    expect(stored?.lines[0]?.lineTotalMinor).toBe(4n * 45_000n);
  });

  it("aplica descuento manual dentro de la política y rechaza el que la supera", async () => {
    const h = harness([product(MESA)]);
    const base = { organizationId: ORG, conversationId: "a0000000-0000-4000-8000-000000000001", validUntil: null, actorMembershipId: null };
    const ok = await issueQuote({ ...base, lines: [{ catalogItemId: MESA, quantity: 1, requestedDiscountBp: 500 }] }, h.deps);
    expect(ok.ok && ok.value.quote.lines[0]).toMatchObject({ discountBp: 500, discountMinor: 2_250n, lineTotalMinor: 42_750n });
    const bad = await issueQuote({ ...base, lines: [{ catalogItemId: MESA, quantity: 1, requestedDiscountBp: 1500 }] }, h.deps);
    expect(bad).toMatchObject({ ok: false, error: { code: "DISCOUNT_NOT_AUTHORIZED" } });
  });

  it("rechaza productos inexistentes, no activos, sin precio o sin líneas", async () => {
    const h = harness([product(MESA, { status: "discontinued" }), product(SILLA, { priceMinor: null })]);
    const base = { organizationId: ORG, conversationId: "a0000000-0000-4000-8000-000000000001", validUntil: null, actorMembershipId: null };
    expect(await issueQuote({ ...base, lines: [{ catalogItemId: MESA, quantity: 1 }] }, h.deps)).toMatchObject({ error: { code: "CATALOG_ITEM_UNAVAILABLE" } });
    expect(await issueQuote({ ...base, lines: [{ catalogItemId: SILLA, quantity: 1 }] }, h.deps)).toMatchObject({ error: { code: "PRICE_UNAVAILABLE" } });
    expect(await issueQuote({ ...base, lines: [{ catalogItemId: "d0000000-0000-4000-8000-0000000000ff", quantity: 1 }] }, h.deps)).toMatchObject({ error: { code: "CATALOG_ITEM_NOT_FOUND" } });
    expect(await issueQuote({ ...base, lines: [] }, h.deps)).toMatchObject({ error: { code: "EMPTY_QUOTE" } });
  });
});
