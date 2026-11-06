import type { Severity } from "@agency/contracts";

/**
 * Cifras que el validador puede verificar. Los montos van en unidades menores (céntimos) para
 * comparar sin errores de coma flotante. `ageDays` es la antigüedad de la fuente: null si no
 * aplica (texto de documento vigente), Infinity si la fuente no tiene fecha.
 */
export type Figure =
  | { kind: "money"; amountMinor: number; currency: string | null; ageDays: number | null }
  | { kind: "quantity"; value: number; unit: string; ageDays: number | null; commitment: boolean }
  | { kind: "percent"; value: number; ageDays: number | null };

export interface Finding {
  ruleCode: string;
  severity: Severity;
  detail: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/*  Números y unidades                                                */
/* ------------------------------------------------------------------ */

/** Número con separador de miles (punto, espacio o coma) o decimal (coma o punto). */
const NUM = String.raw`\d{1,3}(?:[.\u00a0 ]\d{3})+(?:,\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?`;

const MONEY_AFTER_AMOUNT = new RegExp(
  `(?<![\\d.,])(${NUM})\\s*(€|\\$|£|EUR(?![\\p{L}])|euros?(?![\\p{L}])|USD(?![\\p{L}])|d[oó]lares?(?![\\p{L}])|GBP(?![\\p{L}]))`,
  "giu",
);
const MONEY_BEFORE_AMOUNT = new RegExp(
  `(€|\\$|£|EUR(?![\\p{L}])|USD(?![\\p{L}])|GBP(?![\\p{L}]))\\s*(${NUM})`,
  "giu",
);
const PERCENT = new RegExp(`(?<![\\d.,])(${NUM})\\s*(%|por\\s+ciento)`, "giu");
const QUANTITY = new RegExp(
  `(?<![\\d.,])(${NUM})\\s*(m²|m2(?![\\p{L}\\d])|metros?(?![\\p{L}])|m(?![\\p{L}\\d²])|cm(?![\\p{L}])|mm(?![\\p{L}])|kg(?![\\p{L}])|piezas?(?![\\p{L}])|unidades?(?![\\p{L}])|uds?(?![\\p{L}])|ud(?![\\p{L}])|d[ií]as?(?![\\p{L}])|semanas?(?![\\p{L}])|horas?(?![\\p{L}])|h(?![\\p{L}]))`,
  "giu",
);

const COMMITMENT_UNITS = new Set(["dia", "semana", "hora"]);

/** Convierte "1.200", "1,200", "1.200,50", "1200" o "200,5" al valor numérico correcto. */
export function parseNumber(raw: string): number {
  const s = raw.replace(/\u00a0/g, " ");
  if (/^\d{1,3}([. ]\d{3})+(,\d+)?$/.test(s)) return Number(s.replace(/[. ]/g, "").replace(",", "."));
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ""));
  if (/^\d+,\d+$/.test(s)) return Number(s.replace(",", "."));
  return Number(s);
}

export function normalizeCurrency(symbol: string): string {
  const s = symbol.toLowerCase();
  if (s === "€" || s === "eur" || s === "euro" || s === "euros") return "EUR";
  if (s === "$" || s === "usd" || s.startsWith("dólar") || s.startsWith("dolar")) return "USD";
  if (s === "£" || s === "gbp") return "GBP";
  return symbol.toUpperCase();
}

export function normalizeUnit(raw: string): string {
  const u = raw.toLowerCase().replace(/\s+/g, "");
  if (u === "m²" || u === "m2") return "m2";
  if (u === "m" || u.startsWith("metro")) return "m";
  if (["pieza", "piezas", "unidad", "unidades", "ud", "uds"].includes(u)) return "pieza";
  if (["día", "dia", "días", "dias"].includes(u)) return "dia";
  if (u.startsWith("semana")) return "semana";
  if (u.startsWith("hora") || u === "h") return "hora";
  return u;
}

/* ------------------------------------------------------------------ */
/*  Extracción de cifras de un texto                                  */
/* ------------------------------------------------------------------ */

interface Scan {
  figures: Figure[];
  spans: Array<[number, number]>;
}

function scanFigures(text: string): Scan {
  const figures: Figure[] = [];
  const spans: Array<[number, number]> = [];
  const overlaps = (s: number, e: number) => spans.some(([a, b]) => s < b && a < e);

  const run = (re: RegExp, build: (m: RegExpExecArray) => Figure) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (!overlaps(start, end)) {
        figures.push(build(m));
        spans.push([start, end]);
      }
      if (m[0].length === 0) re.lastIndex++;
    }
  };

  run(MONEY_AFTER_AMOUNT, (m) => ({
    kind: "money",
    amountMinor: Math.round(parseNumber(m[1] ?? "0") * 100),
    currency: normalizeCurrency(m[2] ?? ""),
    ageDays: null,
  }));
  run(MONEY_BEFORE_AMOUNT, (m) => ({
    kind: "money",
    amountMinor: Math.round(parseNumber(m[2] ?? "0") * 100),
    currency: normalizeCurrency(m[1] ?? ""),
    ageDays: null,
  }));
  run(PERCENT, (m) => ({ kind: "percent", value: parseNumber(m[1] ?? "0"), ageDays: null }));
  run(QUANTITY, (m) => {
    const unit = normalizeUnit(m[2] ?? "");
    return {
      kind: "quantity",
      value: parseNumber(m[1] ?? "0"),
      unit,
      ageDays: null,
      commitment: COMMITMENT_UNITS.has(unit),
    };
  });
  return { figures, spans };
}

/** Cifras con unidad (monetarias, de cantidad y porcentajes) de un texto. Los números sin unidad se ignoran. */
export function extractFigures(text: string): Figure[] {
  return scanFigures(text).figures;
}

/* ------------------------------------------------------------------ */
/*  Reglas de grounding                                               */
/* ------------------------------------------------------------------ */

export interface GroundingOptions {
  /** Antigüedad (días) a partir de la cual la fuente se marca como desactualizada (aviso). */
  staleAfterDays: number;
}

const DISCOUNT_WORD = /descuent|rebaj|oferta|regalo/i;

function freshness(candidates: Figure[], opts: GroundingOptions): Finding[] {
  const best = Math.min(...candidates.map((c) => c.ageDays ?? 0));
  if (best > 2 * opts.staleAfterDays) {
    return [{ ruleCode: "GROUNDING_STALE", severity: "block", detail: { ageDays: best } }];
  }
  if (best > opts.staleAfterDays) {
    return [{ ruleCode: "DATA_STALE", severity: "warn", detail: { ageDays: best } }];
  }
  return [];
}

/**
 * Toda cifra con unidad del texto debe coincidir con una cifra devuelta por una herramienta
 * de este turno. Montos en unidades menores; moneda comparada cuando el texto la indica.
 */
export function checkGrounding(text: string, toolFigures: Figure[], opts: GroundingOptions): Finding[] {
  const findings: Finding[] = [];
  const discountWords = DISCOUNT_WORD.test(text);

  for (const f of extractFigures(text)) {
    if (f.kind === "money") {
      const matches = toolFigures.filter(
        (t): t is Extract<Figure, { kind: "money" }> =>
          t.kind === "money" &&
          Math.abs(t.amountMinor - f.amountMinor) < 0.5 &&
          (f.currency === null || t.currency === f.currency),
      );
      if (matches.length === 0) {
        const sameAmountOtherCurrency = toolFigures.some(
          (t) => t.kind === "money" && Math.abs(t.amountMinor - f.amountMinor) < 0.5,
        );
        findings.push({
          ruleCode: "GROUNDING_AMOUNT",
          severity: "block",
          detail: {
            amountMinor: f.amountMinor,
            currency: f.currency,
            reason: sameAmountOtherCurrency ? "currency_mismatch" : "not_in_tool_results",
          },
        });
      } else {
        findings.push(...freshness(matches, opts));
      }
    } else if (f.kind === "percent") {
      const matches = toolFigures.filter((t) => t.kind === "percent" && Math.abs(t.value - f.value) < 1e-9);
      if (matches.length === 0) {
        findings.push(
          discountWords
            ? { ruleCode: "DISCOUNT_NOT_AUTHORIZED", severity: "block", detail: { percent: f.value } }
            : { ruleCode: "GROUNDING_AMOUNT", severity: "block", detail: { percent: f.value, reason: "not_in_tool_results" } },
        );
      } else {
        findings.push(...freshness(matches, opts));
      }
    } else {
      const matches = toolFigures.filter(
        (t): t is Extract<Figure, { kind: "quantity" }> =>
          t.kind === "quantity" && Math.abs(t.value - f.value) < 1e-9 && t.unit === f.unit,
      );
      if (matches.length === 0) {
        findings.push(
          f.commitment
            ? { ruleCode: "UNSOURCED_COMMITMENT", severity: "block", detail: { value: f.value, unit: f.unit } }
            : { ruleCode: "GROUNDING_QUANTITY", severity: "block", detail: { value: f.value, unit: f.unit } },
        );
      } else {
        findings.push(...freshness(matches, opts));
      }
    }
  }
  return findings;
}

/** Los identificadores de producto del texto deben existir entre los resultados de herramientas. */
export function checkProductIds(text: string, toolSkus: string[]): Finding[] {
  const known = new Set(toolSkus.map((s) => s.toUpperCase()));
  const mentioned = [...text.matchAll(/\bSKU-\d{4}\b/gi)].map((m) => m[0].toUpperCase());
  return mentioned
    .filter((sku) => !known.has(sku))
    .map((sku) => ({ ruleCode: "GROUNDING_PRODUCT", severity: "block" as const, detail: { sku } }));
}

const PHONE = /(?:\+\d{1,3}[\s.-]?)?(?:\d[\s.-]?){8,}\d/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

/**
 * Sin teléfonos, correos ni notas internas. Las cifras con unidad se excluyen antes de buscar
 * teléfonos (un importe no es un número de teléfono). `allowedDigits` son los del propio contacto.
 */
export function checkPersonalData(
  text: string,
  allowedDigits: string[],
  internalNotes: string | null,
): Finding[] {
  const findings: Finding[] = [];
  const { spans } = scanFigures(text);
  let masked = "";
  let last = 0;
  for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0])) {
    masked += text.slice(last, s) + " ".repeat(e - s);
    last = e;
  }
  masked += text.slice(last);

  for (const m of masked.matchAll(PHONE)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length < 9) continue;
    const ownNumber = allowedDigits.some((d) => d.length > 0 && (digits.endsWith(d) || d.endsWith(digits)));
    if (!ownNumber) findings.push({ ruleCode: "PII_LEAK", severity: "block", detail: { kind: "phone" } });
  }
  for (const m of masked.matchAll(EMAIL)) {
    if (!allowedDigits.some((d) => d.length > 0 && m[0].includes(d))) {
      findings.push({ ruleCode: "PII_LEAK", severity: "block", detail: { kind: "email" } });
    }
  }
  const notes = internalNotes?.trim().toLowerCase() ?? "";
  if (notes.length >= 12 && text.toLowerCase().includes(notes)) {
    findings.push({ ruleCode: "PII_LEAK", severity: "block", detail: { kind: "internal_note" } });
  }
  return findings;
}

export function checkProhibitedTerms(text: string, terms: string[]): Finding[] {
  const lower = text.toLowerCase();
  return terms
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && lower.includes(t.toLowerCase()))
    .map((term) => ({ ruleCode: "POLICY_TERM", severity: "block" as const, detail: { term } }));
}

export function checkLength(text: string, maxTextLength: number): Finding[] {
  return text.length > maxTextLength
    ? [{ ruleCode: "CHANNEL_LENGTH", severity: "block", detail: { length: text.length, max: maxTextLength } }]
    : [];
}

const STOPWORDS = {
  es: ["de", "la", "el", "que", "y", "para", "con", "en", "su", "le", "los", "las", "por"],
  en: ["the", "and", "for", "with", "you", "your", "is", "are", "to"],
} as const;

function guessLanguage(text: string): "es" | "en" | null {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const es = words.filter((w) => (STOPWORDS.es as readonly string[]).includes(w)).length;
  const en = words.filter((w) => (STOPWORDS.en as readonly string[]).includes(w)).length;
  if (es >= 2 && es > en) return "es";
  if (en >= 2 && en > es) return "en";
  return null;
}

export function checkLanguage(text: string, contactLanguage: string): Finding[] {
  const detected = guessLanguage(text);
  return detected !== null && detected !== contactLanguage
    ? [{ ruleCode: "LANGUAGE_MISMATCH", severity: "warn", detail: { detected, expected: contactLanguage } }]
    : [];
}
