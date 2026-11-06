import { describe, expect, it } from "vitest";
import { REFERENCE_PRICING_POLICY as P, priceLine, priceQuote, roundHalfUpDiv, validatePolicy, volumeDiscountBp, type PricingPolicy } from "../src";

const line = (unit: bigint, quantity: number, requestedDiscountBp?: number, currency = "EUR") => ({
  unitPriceMinor: unit,
  quantity,
  currency,
  ...(requestedDiscountBp === undefined ? {} : { requestedDiscountBp }),
});

describe("priceLine (tabla de casos)", () => {
  it.each([
    // [etiqueta, unitario, cantidad, descuento pedido, neto esperado, descuento esperado]
    ["unidad sin tramo", 1000n, 1, undefined, 1000n, 0],
    ["dos unidades", 1000n, 2, undefined, 2000n, 0],
    ["precio mínimo 1 céntimo", 1n, 1, undefined, 1n, 0],
    ["precio cero", 0n, 5, undefined, 0n, 0],
    ["nueve unidades sin tramo", 1000n, 9, undefined, 9000n, 0],
    ["diez unidades activan 5 %", 1000n, 10, undefined, 9500n, 500],
    ["cuarenta y nueve unidades siguen en 5 %", 100n, 49, undefined, 4655n, 245],
    ["cincuenta unidades activan 10 %", 100n, 50, undefined, 4500n, 500],
    ["sesenta unidades con precio impar", 333n, 60, undefined, 17982n, 1998],
    ["descuento manual 2 %", 10000n, 1, 200, 9800n, 200],
    ["descuento manual en el tope 10 %", 10000n, 1, 1000, 9000n, 1000],
    ["descuento manual 0 explícito", 10000n, 1, 0, 10000n, 0],
    ["tramo gana a descuento menor", 1000n, 10, 100, 9500n, 500],
    ["descuento manual gana a tramo menor", 1000n, 10, 800, 9200n, 800],
    ["redondeo mitad hacia arriba (0,5 -> 1)", 1n, 10, 500, 9n, 1],
    ["redondeo por debajo de la mitad", 1n, 1, 499, 1n, 0],
    ["redondeo exacto en la mitad (5 al 10 % -> 0,5 -> 1)", 5n, 1, 1000, 4n, 1],
    ["importe grande sin desbordar", 10n ** 15n, 9, undefined, 9n * 10n ** 15n, 0],
    ["importe grande con tramo", 10n ** 12n, 50, undefined, 45n * 10n ** 12n, 5n * 10n ** 12n],
  ] as const)("%s", (_label, unit, qty, req, net, discount) => {
    const r = priceLine(line(unit, qty, req), P);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.netMinor).toBe(net);
      expect(r.value.discountMinor).toBe(BigInt(discount));
      expect(r.value.grossMinor - r.value.discountMinor).toBe(net);
    }
  });

  it.each([
    ["descuento por encima del tope", 1001, "DISCOUNT_NOT_AUTHORIZED"],
    ["descuento muy alto", 5000, "DISCOUNT_NOT_AUTHORIZED"],
    ["descuento fraccionario", 1.5, "INVALID_DISCOUNT"],
    ["descuento negativo", -1, "INVALID_DISCOUNT"],
    ["descuento fuera de 0..10000", 10001, "INVALID_DISCOUNT"],
  ] as const)("rechaza %s", (_label, req, code) => {
    const r = priceLine(line(1000n, 1, req), P);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe(code);
  });

  it.each([
    ["cantidad cero", 0, "INVALID_QUANTITY"],
    ["cantidad fraccionaria", 1.5, "INVALID_QUANTITY"],
    ["cantidad sobre el límite", 10001, "INVALID_QUANTITY"],
    ["cantidad no finita", Number.NaN, "INVALID_QUANTITY"],
  ] as const)("rechaza %s", (_label, qty, code) => {
    const r = priceLine(line(1000n, qty), P);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe(code);
  });

  it("rechaza precio negativo y moneda distinta de la política", () => {
    const neg = priceLine(line(-1n, 1), P);
    expect(neg.ok).toBe(false);
    if (!neg.ok) expect(neg.error.code).toBe("INVALID_UNIT_PRICE");
    const usd = priceLine(line(1000n, 1, undefined, "USD"), P);
    expect(usd.ok).toBe(false);
    if (!usd.ok) expect(usd.error.code).toBe("CURRENCY_MISMATCH");
  });
});

describe("priceQuote (tabla de casos)", () => {
  it.each([
    ["una línea de 1000 con IVA 21 %", [line(1000n, 1)], 1000n, 210n, 1210n],
    ["dos líneas", [line(1000n, 1), line(500n, 2)], 2000n, 420n, 2420n],
    ["subtotal 1 redondea IVA a 0", [line(1n, 1)], 1n, 0n, 1n],
    ["subtotal 2 redondea IVA a 0", [line(2n, 1)], 2n, 0n, 2n],
    ["subtotal 3 redondea IVA a 1", [line(3n, 1)], 3n, 1n, 4n],
    ["subtotal 50 cae exactamente en medio (10,5 -> 11)", [line(50n, 1)], 50n, 11n, 61n],
    ["líneas con descuento de tramo", [line(1000n, 10)], 9500n, 1995n, 11495n],
  ] as const)("%s", (_label, lines, subtotal, tax, total) => {
    const r = priceQuote(lines, P);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.subtotalMinor).toBe(subtotal);
      expect(r.value.taxMinor).toBe(tax);
      expect(r.value.totalMinor).toBe(total);
    }
  });

  it("suma los descuentos de todas las líneas", () => {
    // 10 unidades de 1000 con tramo 5 % = 500; 1 unidad de 100 con 1 % = 1.
    const r = priceQuote([line(1000n, 10), line(100n, 1, 100)], P);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.discountMinor).toBe(501n);
  });

  it.each([
    ["moneda mezclada", [line(1000n, 1), line(1000n, 1, undefined, "USD")], "CURRENCY_MISMATCH"],
    ["sin líneas", [], "EMPTY_QUOTE"],
  ] as const)("rechaza %s", (_label, lines, code) => {
    const r = priceQuote(lines, P);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe(code);
  });

  it("una política sin impuesto no cobra IVA", () => {
    const r = priceQuote([line(999n, 1)], { ...P, taxRateBp: 0 });
    expect(r.ok && r.value.taxMinor).toBe(0n);
  });
});

describe("política de precios", () => {
  it.each([
    ["moneda en minúsculas", { ...P, currency: "eur" }, "INVALID_POLICY"],
    ["IVA por encima de 100 %", { ...P, taxRateBp: 10001 }, "INVALID_POLICY"],
    ["descuento máximo fraccionario", { ...P, maxDiscountBp: 10.5 }, "INVALID_POLICY"],
    ["tramos desordenados", { ...P, volumeTiers: [{ minQuantity: 50, discountBp: 500 }, { minQuantity: 10, discountBp: 100 }] }, "INVALID_POLICY"],
    ["tramo con cantidad cero", { ...P, volumeTiers: [{ minQuantity: 0, discountBp: 100 }] }, "INVALID_POLICY"],
    ["tramo por encima del tope", { ...P, maxDiscountBp: 400 }, "INVALID_POLICY"],
  ] as const)("rechaza %s", (_label, policy, code) => {
    const r = validatePolicy(policy as PricingPolicy);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe(code);
  });

  it.each([
    [0, 0],
    [9, 0],
    [10, 500],
    [49, 500],
    [50, 1000],
    [500, 1000],
  ] as const)("tramo de volumen para %i unidades = %i bp", (qty, bp) => {
    expect(volumeDiscountBp(qty, P.volumeTiers)).toBe(bp);
  });

  it.each([
    [0n, 10n, 0n],
    [4n, 10n, 0n],
    [5n, 10n, 1n],
    [14n, 10n, 1n],
    [15n, 10n, 2n],
  ] as const)("división con redondeo mitad arriba %s/%s = %s", (n, d, expected) => {
    expect(roundHalfUpDiv(n, d)).toBe(expected);
  });

  it("la política de referencia es válida", () => {
    expect(validatePolicy(P).ok).toBe(true);
  });
});
