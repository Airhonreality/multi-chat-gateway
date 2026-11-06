import { z } from "zod";
import { currencyExponent, parseMoneyToMinor } from "./money";
import type { SourceEvent } from "./ports";

/**
 * Mapeo de columnas de una fuente a catalog_items (docs/04, 6.4). Los valores de `column` son
 * nombres de campo del registro bruto. Sin escritura: este módulo solo transforma y valida.
 */
export const SourceMappingSchema = z
  .object({
    externalId: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(120),
    price: z.string().trim().min(1).max(120),
    currency: z.union([
      z.object({ column: z.string().trim().min(1).max(120) }).strict(),
      z.object({ value: z.string().regex(/^[A-Z]{3}$/) }).strict(),
    ]),
    sku: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().min(1).max(120).optional(),
    category: z.string().trim().min(1).max(120).optional(),
    unit: z.string().trim().min(1).max(120).optional(),
    status: z.string().trim().min(1).max(120).optional(),
    attributes: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
  })
  .strict();

export type SourceMapping = z.infer<typeof SourceMappingSchema>;

export const CATALOG_STATUSES = ["active", "discontinued", "draft"] as const;

/** Fila transformada y validada, lista para upsert. Importes en unidades menores. */
export interface CatalogDraft {
  externalId: string;
  sku: string | null;
  name: string;
  description: string | null;
  category: string | null;
  unit: string | null;
  priceMinor: bigint;
  currency: string;
  status: (typeof CATALOG_STATUSES)[number];
  attributes: Record<string, string>;
}

export interface RowIssue {
  code: string;
  field: string;
  message: string;
}

export type TransformResult = { ok: true; draft: CatalogDraft } | { ok: false; issues: RowIssue[]; externalId: string | null };

/** Texto de una celda: null si falta, está vacía o no es escalar. */
function textOf(raw: Record<string, unknown>, column: string): string | null {
  const value = raw[column];
  if (typeof value === "string") {
    const t = value.trim();
    return t === "" ? null : t;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/** Identificador externo de un registro bruto según el mapeo, o null si falta. */
export function externalIdOf(raw: Record<string, unknown>, mapping: SourceMapping): string | null {
  const text = textOf(raw, mapping.externalId);
  return text === null ? null : text;
}

export function validateMapping(input: unknown): { ok: true; mapping: SourceMapping } | { ok: false; message: string } {
  const parsed = SourceMappingSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues.map((i) => `${i.path.join(".") || "mapping"}: ${i.message}`).join("; ") };
  }
  return { ok: true, mapping: parsed.data };
}

/**
 * Transforma un registro bruto. Acumula todos los problemas de la fila (no se detiene en el primero)
 * para que el operador vea de una vez qué corregir.
 */
export function transformRow(raw: Record<string, unknown>, mapping: SourceMapping): TransformResult {
  const issues: RowIssue[] = [];
  const externalId = textOf(raw, mapping.externalId);
  if (externalId === null) issues.push({ code: "MISSING_FIELD", field: "externalId", message: "Falta el identificador externo" });
  if (externalId !== null && externalId.length > 120) {
    issues.push({ code: "INVALID_EXTERNAL_ID", field: "externalId", message: "Identificador externo demasiado largo" });
  }

  const name = textOf(raw, mapping.name);
  if (name === null) issues.push({ code: "MISSING_FIELD", field: "name", message: "Falta el nombre" });
  if (name !== null && name.length > 200) issues.push({ code: "INVALID_NAME", field: "name", message: "Nombre demasiado largo" });

  let currency: string | null = null;
  if ("value" in mapping.currency) {
    currency = mapping.currency.value;
  } else {
    const text = textOf(raw, mapping.currency.column);
    if (text === null) {
      issues.push({ code: "MISSING_FIELD", field: "currency", message: "Falta la moneda" });
    } else if (!/^[A-Z]{3}$/.test(text.toUpperCase())) {
      issues.push({ code: "INVALID_CURRENCY", field: "currency", message: `"${text}" no es un código ISO 4217` });
    } else {
      currency = text.toUpperCase();
    }
  }
  const exponent = currency === null ? null : currencyExponent(currency);
  if (currency !== null && exponent === null) {
    issues.push({ code: "UNSUPPORTED_CURRENCY", field: "currency", message: `Moneda ${currency} no admitida` });
  }

  let priceMinor: bigint | null = null;
  const priceRaw = raw[mapping.price];
  if (priceRaw === undefined || priceRaw === null || (typeof priceRaw === "string" && priceRaw.trim() === "")) {
    issues.push({ code: "MISSING_FIELD", field: "price", message: "Falta el precio" });
  } else if (typeof priceRaw !== "string" && typeof priceRaw !== "number") {
    issues.push({ code: "INVALID_PRICE", field: "price", message: "El precio no es un número" });
  } else if (exponent !== null) {
    const parsed = parseMoneyToMinor(priceRaw, exponent);
    if (parsed.ok) priceMinor = parsed.value;
    else issues.push({ code: "INVALID_PRICE", field: "price", message: `Precio no válido (${parsed.error})` });
  }

  let status: CatalogDraft["status"] = "active";
  if (mapping.status !== undefined) {
    const text = textOf(raw, mapping.status);
    if (text !== null) {
      if ((CATALOG_STATUSES as readonly string[]).includes(text)) status = text as CatalogDraft["status"];
      else issues.push({ code: "INVALID_STATUS", field: "status", message: `Estado "${text}" no admitido` });
    }
  }

  const attributes: Record<string, string> = {};
  for (const column of mapping.attributes ?? []) {
    const text = textOf(raw, column);
    if (text !== null) attributes[column] = text;
  }

  if (issues.length > 0 || externalId === null || name === null || currency === null || priceMinor === null) {
    return { ok: false, issues, externalId };
  }
  return {
    ok: true,
    draft: {
      externalId,
      sku: mapping.sku === undefined ? null : textOf(raw, mapping.sku),
      name,
      description: mapping.description === undefined ? null : textOf(raw, mapping.description),
      category: mapping.category === undefined ? null : textOf(raw, mapping.category),
      unit: mapping.unit === undefined ? null : textOf(raw, mapping.unit),
      priceMinor,
      currency,
      status,
      attributes,
    },
  };
}

export interface PreviewRow {
  rowNumber: number;
  ok: boolean;
  draft: { externalId: string; name: string; priceMinor: string; currency: string; status: string; sku: string | null } | null;
  issues: RowIssue[];
}

export interface MappingPreview {
  rows: PreviewRow[];
  scanned: number;
  validRows: number;
  invalidRows: number;
  /** Errores de todas las filas, acotados a 100 para la vista. */
  errors: Array<{ rowNumber: number; code: string; field: string; message: string }>;
}

const PREVIEW_ERRORS_MAX = 100;

/**
 * Vista previa de un mapeo: transforma las filas de la fuente sin escribir nada. Devuelve las
 * primeras `limit` filas transformadas y cuenta válidas, inválidas y errores de todas las filas.
 * Detecta identificadores repetidos, igual que la sincronización.
 */
export async function previewMapping(
  events: AsyncIterable<SourceEvent> | Iterable<SourceEvent>,
  mapping: SourceMapping,
  limit: number,
): Promise<MappingPreview> {
  const rows: PreviewRow[] = [];
  const errors: MappingPreview["errors"] = [];
  const seen = new Set<string>();
  let scanned = 0;
  let validRows = 0;
  let invalidRows = 0;

  const addError = (rowNumber: number, issue: RowIssue): void => {
    if (errors.length < PREVIEW_ERRORS_MAX) errors.push({ rowNumber, code: issue.code, field: issue.field, message: issue.message });
  };

  for await (const event of events) {
    if (event.kind === "row_error") {
      scanned++;
      invalidRows++;
      const issue = { code: event.code, field: "row", message: event.message };
      addError(event.rowNumber, issue);
      if (rows.length < limit) rows.push({ rowNumber: event.rowNumber, ok: false, draft: null, issues: [issue] });
      continue;
    }
    if (event.kind !== "row") continue;
    scanned++;
    const result = transformRow(event.raw, mapping);
    let issues: RowIssue[] = [];
    let draft: PreviewRow["draft"] = null;
    if (result.ok) {
      if (seen.has(result.draft.externalId)) {
        issues = [{ code: "DUPLICATE_EXTERNAL_ID", field: "externalId", message: "Identificador repetido en la fuente" }];
      } else {
        seen.add(result.draft.externalId);
        draft = {
          externalId: result.draft.externalId,
          name: result.draft.name,
          priceMinor: result.draft.priceMinor.toString(),
          currency: result.draft.currency,
          status: result.draft.status,
          sku: result.draft.sku,
        };
      }
    } else {
      issues = result.issues;
    }
    const ok = issues.length === 0;
    if (ok) validRows++;
    else {
      invalidRows++;
      for (const issue of issues) addError(event.rowNumber, issue);
    }
    if (rows.length < limit) rows.push({ rowNumber: event.rowNumber, ok, draft: ok ? draft : null, issues });
  }

  return { rows, scanned, validRows, invalidRows, errors };
}
