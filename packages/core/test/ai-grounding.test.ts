import { describe, expect, it } from "vitest";
import {
  checkGrounding,
  checkLanguage,
  checkLength,
  checkPersonalData,
  checkProductIds,
  checkProhibitedTerms,
  extractFigures,
  parseNumber,
  type Figure,
} from "../src/ai/grounding";

const EUR_1200: Figure[] = [{ kind: "money", amountMinor: 120_000, currency: "EUR", ageDays: 0 }];
const OPTS = { staleAfterDays: 30 };

function codesOf(text: string, tools: Figure[], opts = OPTS): string[] {
  return checkGrounding(text, tools, opts).map((f) => `${f.ruleCode}:${f.severity}`);
}

describe("grounding: normalización numérica", () => {
  it.each([
    ["1.200", 1200],
    ["1200", 1200],
    ["1,200", 1200],
    ["1.200,50", 1200.5],
    ["200,5", 200.5],
    ["12.345.678", 12_345_678],
    ["1.5", 1.5],
    ["200", 200],
  ])("parseNumber(%s) = %s", (raw, expected) => {
    expect(parseNumber(raw)).toBeCloseTo(expected, 9);
  });

  it.each([
    ["El total es 1.200 €", [{ kind: "money", amountMinor: 120_000, currency: "EUR" }]],
    ["Son 1200 euros", [{ kind: "money", amountMinor: 120_000, currency: "EUR" }]],
    ["€1.200,50", [{ kind: "money", amountMinor: 120_050, currency: "EUR" }]],
    ["$50", [{ kind: "money", amountMinor: 5_000, currency: "USD" }]],
    ["Tiene 3 mesas", []],
    ["Son 3 m²", [{ kind: "quantity", value: 3, unit: "m2", commitment: false }]],
    ["en 15 días", [{ kind: "quantity", value: 15, unit: "dia", commitment: true }]],
    ["30% de descuento", [{ kind: "percent", value: 30 }]],
  ])("extrae cifras de %s", (text, expected) => {
    const got = extractFigures(text).map((f) => {
      const { ageDays: _a, ...rest } = f as Figure & { ageDays?: unknown };
      return rest;
    });
    expect(got).toMatchObject(expected as object[]);
    expect(got).toHaveLength(expected.length);
  });
});

describe("grounding: cifras monetarias (tabla)", () => {
  it.each([
    ["cifra presente con punto de miles", "El precio es 1.200 €."],
    ["cifra presente sin separador", "El precio es 1200€."],
    ["cifra presente con coma de miles", "Son 1,200 EUR."],
    ["cifra presente con símbolo delante", "Son €1.200."],
    ["cifra presente en EUR como palabra", "Total: 1200 euros."],
    ["texto sin cifras", "Le confirmo el pedido por este canal."],
    ["número sin moneda ni unidad no se valida", "Hay 1.200 tornillos en stock."],
  ])("pasa: %s", (_name, text) => {
    const findings = codesOf(text, EUR_1200).filter((c) => c.startsWith("GROUNDING"));
    expect(findings).toEqual([]);
  });

  it("bloquea una cifra inventada", () => {
    expect(codesOf("El precio es 999 €.", EUR_1200)).toEqual(["GROUNDING_AMOUNT:block"]);
  });

  it("bloquea una cifra que solo se parece (1.201 frente a 1.200)", () => {
    expect(codesOf("El precio es 1.201 €.", EUR_1200)).toEqual(["GROUNDING_AMOUNT:block"]);
  });

  it("bloquea un céntimo de diferencia (1.200,01 frente a 1.200)", () => {
    expect(codesOf("El precio es 1.200,01 €.", EUR_1200)).toEqual(["GROUNDING_AMOUNT:block"]);
  });

  it("bloquea la moneda distinta (1.200 USD frente a 1.200 EUR)", () => {
    const findings = checkGrounding("Son 1.200 USD.", EUR_1200, OPTS);
    expect(findings).toEqual([
      expect.objectContaining({ ruleCode: "GROUNDING_AMOUNT", detail: expect.objectContaining({ reason: "currency_mismatch" }) }),
    ]);
  });

  it("acepta una cifra con moneda de la herramienta aunque el texto use otra forma", () => {
    expect(codesOf("Cuesta EUR 1.200.", EUR_1200).filter((c) => c.startsWith("GROUNDING"))).toEqual([]);
  });
});

describe("grounding: cantidades, plazos y porcentajes", () => {
  const PIECES_2: Figure[] = [{ kind: "quantity", value: 2, unit: "pieza", ageDays: null, commitment: false }];

  it("acepta una cantidad devuelta por quote_preview", () => {
    expect(codesOf("Son 2 piezas.", PIECES_2)).toEqual([]);
  });

  it("bloquea una cantidad inventada", () => {
    expect(codesOf("Son 3 piezas.", PIECES_2)).toEqual(["GROUNDING_QUANTITY:block"]);
  });

  it("bloquea una cantidad con unidad distinta", () => {
    expect(codesOf("Son 2 m2.", PIECES_2)).toEqual(["GROUNDING_QUANTITY:block"]);
  });

  it("bloquea un plazo prometido sin fuente", () => {
    expect(codesOf("Lo tendrá en 10 días.", [])).toEqual(["UNSOURCED_COMMITMENT:block"]);
  });

  it("acepta un plazo con fuente en herramientas", () => {
    const tools: Figure[] = [{ kind: "quantity", value: 10, unit: "dia", ageDays: null, commitment: true }];
    expect(codesOf("Lo tendrá en 10 días.", tools)).toEqual([]);
  });

  it("bloquea un descuento porcentual no autorizado", () => {
    expect(codesOf("Le damos un 30% de descuento.", [])).toEqual(["DISCOUNT_NOT_AUTHORIZED:block"]);
  });

  it("bloquea un porcentaje sin palabra de descuento si no está en herramientas", () => {
    expect(codesOf("Pagará un 5% de IVA.", [])).toEqual(["GROUNDING_AMOUNT:block"]);
  });

  it("acepta un porcentaje devuelto por una herramienta", () => {
    const tools: Figure[] = [{ kind: "percent", value: 5, ageDays: null }];
    expect(codesOf("Pagará un 5% de IVA.", tools)).toEqual([]);
  });
});

describe("grounding: frescura de la fuente", () => {
  it("avisa cuando la fuente supera el umbral (45 días con umbral 30)", () => {
    expect(codesOf("El precio es 1.200 €.", [{ kind: "money", amountMinor: 120_000, currency: "EUR", ageDays: 45 }]))
      .toEqual(["DATA_STALE:warn"]);
  });

  it("bloquea cuando supera el doble del umbral (90 días)", () => {
    expect(codesOf("El precio es 1.200 €.", [{ kind: "money", amountMinor: 120_000, currency: "EUR", ageDays: 90 }]))
      .toEqual(["GROUNDING_STALE:block"]);
  });

  it("bloquea una fuente sin fecha (ageDays infinito)", () => {
    expect(
      codesOf("El precio es 1.200 €.", [
        { kind: "money", amountMinor: 120_000, currency: "EUR", ageDays: Number.POSITIVE_INFINITY },
      ]),
    ).toEqual(["GROUNDING_STALE:block"]);
  });

  it("usa la cifra más reciente si hay varias coincidencias", () => {
    const tools: Figure[] = [
      { kind: "money", amountMinor: 120_000, currency: "EUR", ageDays: 90 },
      { kind: "money", amountMinor: 120_000, currency: "EUR", ageDays: 1 },
    ];
    expect(codesOf("El precio es 1.200 €.", tools)).toEqual([]);
  });
});

describe("validación de identificadores, datos personales y reglas de texto", () => {
  it.each([
    ["SKU-0001 existe en herramientas", "Tenemos SKU-0001.", ["SKU-0001"], []],
    ["SKU-9999 no existe", "Tenemos SKU-9999.", ["SKU-0001"], ["GROUNDING_PRODUCT"]],
  ])("productos: %s", (_n, text, skus, expected) => {
    expect(checkProductIds(text, skus).map((f) => f.ruleCode)).toEqual(expected);
  });

  it.each([
    ["teléfono del propio contacto", "Le llamamos al +34 600 123 456.", ["34600123456"], []],
    ["teléfono ajeno", "Llame al +34 611 222 333.", ["34600123456"], ["PII_LEAK"]],
    ["correo ajeno", "Escriba a juan@ejemplo.com.", [], ["PII_LEAK"]],
    ["importe grande no es teléfono", "Total 1.200.000 €.", [], []],
  ])("datos personales: %s", (_n, text, digits, expected) => {
    expect(checkPersonalData(text, digits, null).map((f) => f.ruleCode)).toEqual(expected);
  });

  it("no filtra notas internas", () => {
    const findings = checkPersonalData("Cliente moroso, no dar descuento.", [], "Cliente moroso, no dar descuento");
    expect(findings.map((f) => f.detail.kind)).toEqual(["internal_note"]);
  });

  it("bloquea términos prohibidos sin distinguir mayúsculas", () => {
    expect(checkProhibitedTerms("Ofrecemos GARANTÍA TOTAL", ["garantía total"]).map((f) => f.ruleCode)).toEqual(["POLICY_TERM"]);
  });

  it("marca longitud por encima del canal", () => {
    expect(checkLength("x".repeat(11), 10).map((f) => f.ruleCode)).toEqual(["CHANNEL_LENGTH"]);
    expect(checkLength("x".repeat(10), 10)).toEqual([]);
  });

  it("avisa de idioma distinto al del contacto", () => {
    expect(checkLanguage("Thank you for your message, we are happy to help you with the order.", "es").map((f) => f.ruleCode))
      .toEqual(["LANGUAGE_MISMATCH"]);
    expect(checkLanguage("Gracias por escribirnos, le ayudamos con el pedido.", "es")).toEqual([]);
  });
});
