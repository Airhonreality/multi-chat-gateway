import { z } from "zod";
import type { CatalogItem } from "../domain";

/**
 * Búsqueda estructurada sobre catalog_items: campos, categoría, unidad, precio y atributos.
 * Pura y determinista: el adaptador entrega los ítems de la organización y este módulo filtra
 * y ordena. En PostgreSQL el mismo contrato se traduce a WHERE sobre índices (E11/E12).
 */

const CatalogStatus = z.enum(["active", "discontinued", "draft"]);

export const CatalogFiltersSchema = z
  .object({
    text: z.string().trim().min(1).max(120).optional(),
    category: z.string().trim().min(1).max(80).optional(),
    unit: z.string().trim().min(1).max(20).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
    minPriceMinor: z.bigint().nonnegative().optional(),
    maxPriceMinor: z.bigint().nonnegative().optional(),
    status: CatalogStatus.optional(),
    attributes: z.record(z.string().min(1).max(60), z.union([z.string().max(120), z.number(), z.boolean()])).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .refine(
    (f) => f.minPriceMinor === undefined || f.maxPriceMinor === undefined || f.minPriceMinor <= f.maxPriceMinor,
    { message: "minPriceMinor no puede superar maxPriceMinor", path: ["minPriceMinor"] },
  );

export type CatalogFilters = z.input<typeof CatalogFiltersSchema>;

export interface CatalogSearchHit {
  item: CatalogItem;
  score: number;
}

export interface CatalogSearchResult {
  items: CatalogItem[];
  total: number;
}

/** Minúsculas, sin marcas diacríticas. Sirve para comparar texto en español. */
export function normalizeText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

function tokensOf(text: string): string[] {
  return normalizeText(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
}

/** Puntuación: coincidencias en nombre o SKU pesan el doble que en descripción o categoría. */
function scoreItem(item: CatalogItem, tokens: string[]): number {
  const strong = normalizeText(`${item.name} ${item.sku ?? ""}`);
  const weak = normalizeText(`${item.description ?? ""} ${item.category ?? ""}`);
  let score = 0;
  for (const token of tokens) {
    if (strong.includes(token)) score += 2;
    else if (weak.includes(token)) score += 1;
    else return 0;
  }
  return score;
}

function attributesMatch(item: CatalogItem, filters: Record<string, string | number | boolean>): boolean {
  const attrs = item.attributes;
  if (attrs === null || typeof attrs !== "object" || Array.isArray(attrs)) return false;
  const record = attrs as Record<string, unknown>;
  return Object.entries(filters).every(([key, value]) => Object.prototype.hasOwnProperty.call(record, key) && String(record[key]) === String(value));
}

/**
 * Filtra y ordena. Orden: puntuación de texto (desc), nombre (asc), id (asc). Sin texto, orden
 * por nombre. Un ítem sin precio queda fuera de cualquier filtro de precio.
 */
export function searchStructured(items: readonly CatalogItem[], filters: CatalogFilters): CatalogSearchResult {
  const parsed = CatalogFiltersSchema.safeParse(filters);
  if (!parsed.success) throw new Error(`Filtros no válidos: ${parsed.error.issues[0]?.message ?? "revisar"}`);
  const f = parsed.data;
  const tokens = f.text === undefined ? [] : tokensOf(f.text);
  const status = f.status ?? "active";

  const hits: CatalogSearchHit[] = [];
  for (const item of items) {
    if (item.status !== status) continue;
    if (f.category !== undefined && normalizeText(item.category ?? "") !== normalizeText(f.category)) continue;
    if (f.unit !== undefined && normalizeText(item.unit ?? "") !== normalizeText(f.unit)) continue;
    if (f.currency !== undefined && item.currency !== f.currency) continue;
    if (f.minPriceMinor !== undefined || f.maxPriceMinor !== undefined) {
      if (item.priceMinor === null) continue;
      if (f.minPriceMinor !== undefined && item.priceMinor < f.minPriceMinor) continue;
      if (f.maxPriceMinor !== undefined && item.priceMinor > f.maxPriceMinor) continue;
    }
    if (f.attributes !== undefined && !attributesMatch(item, f.attributes)) continue;
    let score = 0;
    if (tokens.length > 0) {
      score = scoreItem(item, tokens);
      if (score === 0) continue;
    }
    hits.push({ item, score });
  }

  hits.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.item.name !== b.item.name) return a.item.name < b.item.name ? -1 : 1;
    return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
  });
  const limit = f.limit ?? 20;
  return { items: hits.slice(0, limit).map((h) => h.item), total: hits.length };
}
