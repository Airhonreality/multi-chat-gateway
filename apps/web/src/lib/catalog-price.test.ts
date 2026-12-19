import { describe, expect, it } from "vitest";
import { formatCatalogPrice } from "./catalog-price";

describe("formatCatalogPrice", () => {
  it("sin precio o sin moneda no hay texto", () => {
    expect(formatCatalogPrice(null, "EUR")).toBeNull();
    expect(formatCatalogPrice(BigInt(1250), null)).toBeNull();
    expect(formatCatalogPrice(BigInt(1250), "  ")).toBeNull();
  });

  it("convierte unidades menores a importe con dos decimales", () => {
    const text = formatCatalogPrice(BigInt(1250), "EUR") ?? "";
    expect(text).toContain("12,50");
    expect(text).toContain("€");
  });

  it("respeta las monedas sin decimales", () => {
    const text = formatCatalogPrice(BigInt(1250), "JPY") ?? "";
    expect(text).toMatch(/1\.?250/);
    expect(text).not.toMatch(/12[.,]50/);
  });

  it("una moneda inválida no lanza error", () => {
    expect(formatCatalogPrice(BigInt(1250), "ZZZ-NO")).toContain("12");
  });
});
