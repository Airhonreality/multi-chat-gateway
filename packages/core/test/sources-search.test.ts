import { describe, expect, it } from "vitest";
import { normalizeText, searchStructured, type CatalogItem } from "../src";
import { ORG } from "./sources-fakes";

function item(over: Partial<CatalogItem> & { id: string; name: string }): CatalogItem {
  return {
    organizationId: ORG,
    dataSourceId: null,
    externalId: over.id,
    sku: null,
    description: null,
    category: null,
    unit: "pieza",
    priceMinor: 1000n,
    currency: "EUR",
    attributes: {},
    status: "active",
    sourceUpdatedAt: null,
    contentHash: "h",
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...over,
  };
}

const CATALOG: CatalogItem[] = [
  item({ id: "01", name: "Mesa de Roble", sku: "MR-01", category: "Mesas", priceMinor: 45000n, attributes: { acabado: "barnizado", ancho: 120 } }),
  item({ id: "02", name: "Mesa auxiliar", sku: "MA-02", category: "Mesas", priceMinor: 9000n, attributes: { acabado: "lacado" } }),
  item({ id: "03", name: "Silla Nórdica", sku: "SN-03", category: "Sillas", priceMinor: 6500n, description: "Asiento de haya" }),
  item({ id: "04", name: "Banco de pino", category: "Bancos", unit: "ml", priceMinor: null }),
  item({ id: "05", name: "Mesa vieja", sku: "MV-05", category: "Mesas", priceMinor: 3000n, status: "discontinued" }),
  item({ id: "06", name: "Armario empotrado", category: "Armarios", unit: "m2", priceMinor: 150000n, currency: "USD" }),
];

const names = (items: CatalogItem[]) => items.map((i) => i.name);

describe("searchStructured", () => {
  it("por defecto solo devuelve ítems activos ordenados por nombre", () => {
    const r = searchStructured(CATALOG, {});
    expect(r.total).toBe(5);
    expect(names(r.items)).toEqual(["Armario empotrado", "Banco de pino", "Mesa auxiliar", "Mesa de Roble", "Silla Nórdica"]);
  });

  it("texto sin distinguir mayúsculas ni acentos", () => {
    expect(names(searchStructured(CATALOG, { text: "NORDICA" }).items)).toEqual(["Silla Nórdica"]);
    expect(names(searchStructured(CATALOG, { text: "silla nordica" }).items)).toEqual(["Silla Nórdica"]);
  });

  it("el texto debe aparecer en todos los términos y puntúa nombre y SKU por encima de la descripción", () => {
    const r = searchStructured(CATALOG, { text: "mesa" });
    expect(names(r.items)).toEqual(["Mesa auxiliar", "Mesa de Roble"]);
    expect(searchStructured(CATALOG, { text: "mesa haya" }).total).toBe(0);
    expect(names(searchStructured(CATALOG, { text: "haya" }).items)).toEqual(["Silla Nórdica"]);
  });

  it("filtra por categoría y unidad", () => {
    expect(names(searchStructured(CATALOG, { category: "mesas" }).items)).toEqual(["Mesa auxiliar", "Mesa de Roble"]);
    expect(names(searchStructured(CATALOG, { unit: "m2" }).items)).toEqual(["Armario empotrado"]);
    expect(names(searchStructured(CATALOG, { status: "discontinued" }).items)).toEqual(["Mesa vieja"]);
  });

  it("filtra por rango de precio en unidades menores y excluye ítems sin precio", () => {
    expect(names(searchStructured(CATALOG, { minPriceMinor: 6500n, maxPriceMinor: 9000n }).items)).toEqual(["Mesa auxiliar", "Silla Nórdica"]);
    expect(names(searchStructured(CATALOG, { minPriceMinor: 0n }).items)).not.toContain("Banco de pino");
    expect(names(searchStructured(CATALOG, { maxPriceMinor: 0n }).items)).toEqual([]);
  });

  it("filtra por moneda y por atributos", () => {
    expect(names(searchStructured(CATALOG, { currency: "USD" }).items)).toEqual(["Armario empotrado"]);
    expect(names(searchStructured(CATALOG, { attributes: { acabado: "lacado" } }).items)).toEqual(["Mesa auxiliar"]);
    expect(names(searchStructured(CATALOG, { attributes: { ancho: 120 } }).items)).toEqual(["Mesa de Roble"]);
    expect(names(searchStructured(CATALOG, { attributes: { acabado: "lacado", ancho: 1 } }).items)).toEqual([]);
  });

  it("combina filtros y respeta el límite, con total sin acotar", () => {
    const r = searchStructured(CATALOG, { category: "Mesas", limit: 1 });
    expect(r.items).toHaveLength(1);
    expect(r.total).toBe(2);
  });

  it("rechaza filtros inválidos", () => {
    expect(() => searchStructured(CATALOG, { minPriceMinor: 10n, maxPriceMinor: 5n })).toThrow();
    expect(() => searchStructured(CATALOG, { limit: 0 })).toThrow();
    expect(() => searchStructured(CATALOG, { currency: "eur" })).toThrow();
    expect(() => searchStructured(CATALOG, { minPriceMinor: -1n })).toThrow();
  });

  it("normaliza texto quitando diacríticos", () => {
    expect(normalizeText("Árbol Ñandú")).toBe("arbol nandu");
  });
});
