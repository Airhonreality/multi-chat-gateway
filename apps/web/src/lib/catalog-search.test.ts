import { describe, expect, it } from "vitest";
import {
  CATALOG_QUERY_MAX_LENGTH,
  CATALOG_QUICK_SEARCH_LIMIT,
  parseCatalogQuery,
  toCatalogPickerHits,
  type CatalogSearchItemLike,
} from "./catalog-search";

function item(overrides: Partial<CatalogSearchItemLike> & { id: string; name: string }): CatalogSearchItemLike {
  return { sku: null, category: null, priceMinor: null, currency: null, ...overrides };
}

describe("parseCatalogQuery", () => {
  it("recorta espacios y acepta una consulta válida", () => {
    expect(parseCatalogQuery("  camiseta  ")).toEqual({ ok: true, query: "camiseta" });
  });

  it("rechaza la consulta vacía, ausente o solo con espacios", () => {
    expect(parseCatalogQuery("")).toEqual({ ok: false, reason: "empty" });
    expect(parseCatalogQuery("   ")).toEqual({ ok: false, reason: "empty" });
    expect(parseCatalogQuery(null)).toEqual({ ok: false, reason: "empty" });
    expect(parseCatalogQuery(undefined)).toEqual({ ok: false, reason: "empty" });
  });

  it("rechaza una consulta por encima del límite en vez de truncarla", () => {
    expect(parseCatalogQuery("a".repeat(CATALOG_QUERY_MAX_LENGTH))).toMatchObject({ ok: true });
    expect(parseCatalogQuery("a".repeat(CATALOG_QUERY_MAX_LENGTH + 1))).toEqual({ ok: false, reason: "too_long" });
  });
});

describe("toCatalogPickerHits", () => {
  it("formatea el precio y conserva el orden recibido", () => {
    const hits = toCatalogPickerHits([
      item({ id: "a", name: "Silla", sku: "SIL-1", category: "Mobiliario", priceMinor: BigInt(1250), currency: "EUR" }),
      item({ id: "b", name: "Mesa" }),
    ]);
    expect(hits[0]).toMatchObject({ id: "a", name: "Silla", sku: "SIL-1", category: "Mobiliario" });
    expect(hits[0]?.priceLabel).toContain("12,50");
    expect(hits[1]).toMatchObject({ id: "b", name: "Mesa", sku: null, category: null, priceLabel: null });
  });

  it("muestra como mucho el límite del buscador", () => {
    const many = Array.from({ length: 9 }, (_, i) => item({ id: `p${i}`, name: `Producto ${i}` }));
    const hits = toCatalogPickerHits(many);
    expect(hits).toHaveLength(CATALOG_QUICK_SEARCH_LIMIT);
    expect(hits.map((h) => h.id)).toEqual(["p0", "p1", "p2", "p3", "p4"]);
  });

  it("con lista vacía devuelve lista vacía y un límite negativo no lanza", () => {
    expect(toCatalogPickerHits([])).toEqual([]);
    expect(toCatalogPickerHits([item({ id: "a", name: "X" })], -1)).toEqual([]);
  });

  it("el resultado es serializable a JSON (sin bigint)", () => {
    const hits = toCatalogPickerHits([item({ id: "a", name: "X", priceMinor: BigInt(999), currency: "EUR" })]);
    expect(() => JSON.stringify(hits)).not.toThrow();
  });
});
