import { describe, expect, it } from "vitest";
import { createQuote } from "../src";
import type { CatalogItem, Contact } from "../src";
import { FixedClock, MEMBERSHIP, ORG, OTHER_ORG, SequentialIds, emptyPorts, newConversation, withUow } from "./fakes";

const CONTACT_ID = "c0000000-0000-4000-8000-000000000001";
const MESA = "d0000000-0000-4000-8000-000000000001";
const SILLA = "d0000000-0000-4000-8000-000000000002";

function product(over: Partial<CatalogItem> = {}): CatalogItem {
  return {
    id: MESA,
    organizationId: ORG,
    dataSourceId: null,
    externalId: "MESA-ROBLE",
    sku: "MR-01",
    name: "Mesa de roble",
    description: null,
    category: "mesas",
    unit: "pieza",
    priceMinor: 45_000n,
    currency: "EUR",
    attributes: {},
    status: "active",
    sourceUpdatedAt: null,
    contentHash: "h1",
    updatedAt: new Date("2024-06-01T00:00:00Z"),
    ...over,
  };
}

function setup(contactId: string | null = CONTACT_ID) {
  const ports = emptyPorts();
  const conv = newConversation({ contactId });
  void ports.conversations.save(conv);
  const contact: Contact = {
    id: CONTACT_ID,
    organizationId: ORG,
    displayName: "Lucía Martínez",
    phoneE164: null,
    email: null,
    tags: [],
    stageId: null,
    projectId: "p0000000-0000-4000-8000-000000000001",
    segment: "lead",
    notesPinned: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  void ports.contacts.upsert(contact);
  void ports.catalog.upsert(product());
  void ports.catalog.upsert(product({ id: SILLA, sku: "SI-02", name: "Silla", priceMinor: 9_950n }));
  const deps = withUow({
    conversations: ports.conversations,
    contacts: ports.contacts,
    catalog: ports.catalog,
    quotes: ports.quotes,
    clock: new FixedClock(),
    ids: new SequentialIds(),
  });
  return { ports, conv, deps };
}

describe("createQuote: cotización desde conversación", () => {
  it("crea un borrador con líneas, totales y proyecto del contacto", async () => {
    const { ports, conv, deps } = setup();
    const res = await createQuote(
      {
        organizationId: ORG,
        conversationId: conv.id,
        lines: [
          { catalogItemId: MESA, quantity: 2 },
          { catalogItemId: SILLA, quantity: 4 },
        ],
        validUntil: null,
        actorMembershipId: MEMBERSHIP,
      },
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const q = res.value.quote;
    expect(q).toMatchObject({ status: "draft", currency: "EUR", contactId: CONTACT_ID, projectId: "p0000000-0000-4000-8000-000000000001" });
    expect(q.lines[0]).toMatchObject({ sku: "MR-01", quantity: 2, unitPriceMinor: 45_000n, lineTotalMinor: 90_000n });
    expect(q.lines[1]).toMatchObject({ quantity: 4, lineTotalMinor: 39_800n });
    expect(q.subtotalMinor).toBe(129_800n);
    expect(q.totalMinor).toBe(129_800n);
    expect(await ports.quotes.findById(q.id, ORG)).not.toBeNull();
  });

  it("las líneas congelan el precio: cambiar el catálogo después no altera la cotización", async () => {
    const { ports, conv, deps } = setup();
    const res = await createQuote(
      { organizationId: ORG, conversationId: conv.id, lines: [{ catalogItemId: MESA, quantity: 1 }], validUntil: null, actorMembershipId: null },
      deps,
    );
    if (!res.ok) throw new Error("debería crearse");
    await ports.catalog.upsert(product({ priceMinor: 99_999n }));
    const stored = await ports.quotes.findById(res.value.quote.id, ORG);
    expect(stored?.lines[0]?.unitPriceMinor).toBe(45_000n);
  });

  it("rechaza una cotización sin líneas", async () => {
    const { conv, deps } = setup();
    const res = await createQuote({ organizationId: ORG, conversationId: conv.id, lines: [], validUntil: null, actorMembershipId: null }, deps);
    expect(res).toMatchObject({ ok: false, error: { code: "EMPTY_QUOTE" } });
  });

  it("rechaza una cantidad no entera o no positiva", async () => {
    const { conv, deps } = setup();
    const res = await createQuote({ organizationId: ORG, conversationId: conv.id, lines: [{ catalogItemId: MESA, quantity: 0 }], validUntil: null, actorMembershipId: null }, deps);
    expect(res).toMatchObject({ ok: false, error: { code: "INVALID_QUANTITY" } });
  });

  it("rechaza un producto descatalogado", async () => {
    const { ports, conv, deps } = setup();
    await ports.catalog.upsert(product({ status: "discontinued" }));
    const res = await createQuote({ organizationId: ORG, conversationId: conv.id, lines: [{ catalogItemId: MESA, quantity: 1 }], validUntil: null, actorMembershipId: null }, deps);
    expect(res).toMatchObject({ ok: false, error: { code: "CATALOG_ITEM_UNAVAILABLE" } });
  });

  it("rechaza un producto sin precio", async () => {
    const { ports, conv, deps } = setup();
    await ports.catalog.upsert(product({ priceMinor: null }));
    const res = await createQuote({ organizationId: ORG, conversationId: conv.id, lines: [{ catalogItemId: MESA, quantity: 1 }], validUntil: null, actorMembershipId: null }, deps);
    expect(res).toMatchObject({ ok: false, error: { code: "PRICE_UNAVAILABLE" } });
  });

  it("rechaza una conversación sin contacto vinculado", async () => {
    const { conv, deps } = setup(null);
    const res = await createQuote({ organizationId: ORG, conversationId: conv.id, lines: [{ catalogItemId: MESA, quantity: 1 }], validUntil: null, actorMembershipId: null }, deps);
    expect(res).toMatchObject({ ok: false, error: { code: "NO_CONTACT" } });
  });

  it("no usa productos de otra organización (CATALOG_ITEM_NOT_FOUND)", async () => {
    const { conv, deps } = setup();
    const res = await createQuote({ organizationId: OTHER_ORG, conversationId: conv.id, lines: [{ catalogItemId: MESA, quantity: 1 }], validUntil: null, actorMembershipId: null }, { ...deps, contacts: deps.contacts });
    expect(res).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});
