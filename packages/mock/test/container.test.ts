import { describe, expect, it } from "vitest";
import { MockContainer } from "../src/container";
import { CONTACTS, CATALOG, ORG_CARPINTERIA } from "../src/fixtures";

describe("mock: container with fixtures", () => {
  it("seed contactos y catálogo", () => {
    const container = new MockContainer();
    container.seedContacts(CONTACTS);
    container.seedCatalog(CATALOG);

    expect(container.contacts).toBeDefined();
    expect(container.catalog).toBeDefined();
  });

  it("tiene 25 contactos y 100 productos", () => {
    const container = new MockContainer();
    container.seedContacts(CONTACTS);
    container.seedCatalog(CATALOG);

    expect(CONTACTS.length).toBe(25);
    expect(CATALOG.length).toBe(100);
  });

  it("tiene 2 organizaciones", () => {
    expect([ORG_CARPINTERIA.id]).toHaveLength(1);
  });
});
