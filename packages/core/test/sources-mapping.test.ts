import { describe, expect, it } from "vitest";
import {
  currencyExponent,
  formatMinor,
  parseMoneyToMinor,
  previewMapping,
  transformRow,
  validateMapping,
  type SourceEvent,
  type SourceMapping,
} from "../src";

const MAPPING: SourceMapping = {
  externalId: "ref",
  name: "nombre",
  price: "precio",
  currency: { value: "EUR" },
  sku: "sku",
  category: "cat",
  unit: "ud",
  status: "estado",
  attributes: ["color"],
};

describe("parseMoneyToMinor (tabla)", () => {
  it.each([
    ["1200", 2, 120000n],
    ["1.200", 2, 120000n],
    ["1.200,50", 2, 120050n],
    ["1,200.50", 2, 120050n],
    ["12,5", 2, 1250n],
    ["12.50", 2, 1250n],
    ["0,99", 2, 99n],
    ["0", 2, 0n],
    ["0.00", 2, 0n],
    ["12.345", 2, 1234500n],
    ["1.234,500", 2, 123450n],
    ["€ 1 200", 2, 120000n],
    ["1200,5", 2, 120050n],
    ["500", 0, 500n],
    ["500,0", 0, 500n],
    ["1.234.567,89", 2, 123456789n],
    [20000, 2, 2000000n],
    [12.5, 2, 1250n],
    [0.1, 2, 10n],
  ] as const)("%s (exp %i) -> %s", (input, exp, expected) => {
    const r = parseMoneyToMinor(input, exp);
    expect(r).toEqual({ ok: true, value: expected });
  });

  it.each([
    ["", 2, "EMPTY"],
    ["-5", 2, "NEGATIVE"],
    ["abc", 2, "NOT_NUMERIC"],
    ["1e3", 2, "NOT_NUMERIC"],
    ["1.234,567", 2, "PRECISION_LOSS"],
    ["12.3456", 2, "PRECISION_LOSS"],
    ["1,2,3", 2, "AMBIGUOUS"],
    ["1,2.50", 2, "AMBIGUOUS"],
    ["1234.200", 2, "AMBIGUOUS"],
    ["500,5", 0, "PRECISION_LOSS"],
  ] as const)("rechaza %s (exp %i) como %s", (input, exp, code) => {
    const r = parseMoneyToMinor(input, exp);
    expect(r).toEqual({ ok: false, error: code });
  });

  it("formatea unidades menores sin flotantes", () => {
    expect(formatMinor(123456n, 2)).toBe("1234.56");
    expect(formatMinor(5n, 2)).toBe("0.05");
    expect(formatMinor(500n, 0)).toBe("500");
  });

  it("conoce las monedas admitidas", () => {
    expect(currencyExponent("EUR")).toBe(2);
    expect(currencyExponent("JPY")).toBe(0);
    expect(currencyExponent("XYZ")).toBeNull();
  });
});

describe("transformRow", () => {
  it("transforma una fila válida con todos los campos", () => {
    const r = transformRow(
      { ref: "A1", nombre: " Mesa ", precio: "1.200,50", sku: "M-1", cat: "Mesas", ud: "pieza", estado: "active", color: "roble" },
      MAPPING,
    );
    expect(r).toEqual({
      ok: true,
      draft: {
        externalId: "A1",
        sku: "M-1",
        name: "Mesa",
        description: null,
        category: "Mesas",
        unit: "pieza",
        priceMinor: 120050n,
        currency: "EUR",
        status: "active",
        attributes: { color: "roble" },
      },
    });
  });

  it.each([
    ["sin identificador", { nombre: "X", precio: "1" }, "MISSING_FIELD"],
    ["sin nombre", { ref: "A", precio: "1" }, "MISSING_FIELD"],
    ["precio no numérico", { ref: "A", nombre: "X", precio: "abc" }, "INVALID_PRICE"],
    ["precio negativo", { ref: "A", nombre: "X", precio: "-3" }, "INVALID_PRICE"],
    ["precio vacío", { ref: "A", nombre: "X", precio: "" }, "MISSING_FIELD"],
    ["precio con decimales de más", { ref: "A", nombre: "X", precio: "1,2345" }, "INVALID_PRICE"],
    ["precio objeto", { ref: "A", nombre: "X", precio: { v: 1 } }, "INVALID_PRICE"],
    ["estado desconocido", { ref: "A", nombre: "X", precio: "1", estado: "raro" }, "INVALID_STATUS"],
    ["nombre demasiado largo", { ref: "A", nombre: "x".repeat(201), precio: "1" }, "INVALID_NAME"],
  ] as const)("rechaza fila: %s", (_label, raw, code) => {
    const r = transformRow(raw as Record<string, unknown>, MAPPING);
    expect(r.ok).toBe(false);
    if (!r.ok && code !== null) expect(r.issues.map((i) => i.code)).toContain(code);
  });

  it("acumula todos los problemas de la fila", () => {
    const r = transformRow({ ref: "A", precio: "x", estado: "raro" }, MAPPING);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.code).sort()).toEqual(["INVALID_PRICE", "INVALID_STATUS", "MISSING_FIELD"]);
  });

  it("valida la moneda por columna", () => {
    const mapping: SourceMapping = { ...MAPPING, currency: { column: "moneda" } };
    expect(transformRow({ ref: "A", nombre: "X", precio: "1", moneda: "eur" }, mapping).ok).toBe(true);
    const bad = transformRow({ ref: "A", nombre: "X", precio: "1", moneda: "XYZ" }, mapping);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues[0]?.code).toBe("UNSUPPORTED_CURRENCY");
    const malformed = transformRow({ ref: "A", nombre: "X", precio: "1", moneda: "eu" }, mapping);
    if (!malformed.ok) expect(malformed.issues[0]?.code).toBe("INVALID_CURRENCY");
  });

  it("omite atributos vacíos y conserva el identificador para reclamarlo", () => {
    const r = transformRow({ ref: "A9", nombre: "X", precio: "1", color: "" }, MAPPING);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.draft.attributes).toEqual({});
    const broken = transformRow({ ref: "A9", precio: "x" }, MAPPING);
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.externalId).toBe("A9");
  });
});

describe("validateMapping", () => {
  it("acepta un mapeo válido y rechaza campos desconocidos", () => {
    expect(validateMapping(MAPPING).ok).toBe(true);
    const bad = validateMapping({ ...MAPPING, extra: "x" });
    expect(bad.ok).toBe(false);
    expect(validateMapping({ ...MAPPING, currency: { value: "eur" } }).ok).toBe(false);
  });
});

describe("previewMapping", () => {
  async function* events(list: SourceEvent[]): AsyncIterable<SourceEvent> {
    for (const e of list) yield e;
  }

  it("devuelve N filas transformadas y cuenta todos los errores sin escribir", async () => {
    const list: SourceEvent[] = [
      { kind: "row", rowNumber: 1, raw: { ref: "A", nombre: "Uno", precio: "10" }, sourceUpdatedAt: null },
      { kind: "row", rowNumber: 2, raw: { ref: "B", nombre: "Dos", precio: "x" }, sourceUpdatedAt: null },
      { kind: "row", rowNumber: 3, raw: { ref: "A", nombre: "Repetido", precio: "5" }, sourceUpdatedAt: null },
      { kind: "row_error", rowNumber: 4, code: "MALFORMED_ROW", message: "columnas de más" },
      { kind: "skip", rowNumber: 5, raw: {} },
      { kind: "row", rowNumber: 6, raw: { ref: "C", nombre: "Tres", precio: "7,5" }, sourceUpdatedAt: null },
    ];
    const preview = await previewMapping(events(list), MAPPING, 2);
    expect(preview.scanned).toBe(5);
    expect(preview.validRows).toBe(2);
    expect(preview.invalidRows).toBe(3);
    expect(preview.rows).toHaveLength(2);
    expect(preview.rows[0]).toMatchObject({ rowNumber: 1, ok: true, draft: { priceMinor: "1000" } });
    expect(preview.rows[1]).toMatchObject({ rowNumber: 2, ok: false, draft: null });
    expect(preview.errors.map((e) => e.code)).toEqual(["INVALID_PRICE", "DUPLICATE_EXTERNAL_ID", "MALFORMED_ROW"]);
  });
});
