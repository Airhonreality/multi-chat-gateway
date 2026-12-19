import { formatCatalogPrice } from "./catalog-price";

/**
 * Búsqueda rápida de productos para el panel de contexto (CG-07, P-05). Funciones puras: validan la
 * consulta y dan forma a los resultados. La búsqueda en sí la hace el repositorio de catálogo
 * (`container.catalog.search`), el mismo que usa /catalog.
 */

/** Máximo de productos que muestra el buscador del panel. */
export const CATALOG_QUICK_SEARCH_LIMIT = 5;
/** Longitud máxima de la consulta. Más larga se rechaza en vez de truncarse en silencio. */
export const CATALOG_QUERY_MAX_LENGTH = 120;

export type CatalogQueryParse = { ok: true; query: string } | { ok: false; reason: "empty" | "too_long" };

/** Valida el parámetro `q` del endpoint: sin espacios sobrantes, no vacío y con longitud acotada. */
export function parseCatalogQuery(raw: string | null | undefined): CatalogQueryParse {
  const query = (raw ?? "").trim();
  if (query.length === 0) return { ok: false, reason: "empty" };
  if (query.length > CATALOG_QUERY_MAX_LENGTH) return { ok: false, reason: "too_long" };
  return { ok: true, query };
}

/** Producto tal como lo devuelve el repositorio. Solo se usan los campos que muestra el buscador. */
export interface CatalogSearchItemLike {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  priceMinor: bigint | null;
  currency: string | null;
}

/** Resultado ya formateado que viaja en JSON (sin bigint). `priceLabel` es null si el producto no tiene precio. */
export interface CatalogPickerHit {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  priceLabel: string | null;
}

/** Da forma a los resultados del repositorio: recorta a `limit` y formatea el precio. Mantiene el orden recibido. */
export function toCatalogPickerHits(
  items: readonly CatalogSearchItemLike[],
  limit: number = CATALOG_QUICK_SEARCH_LIMIT,
): CatalogPickerHit[] {
  return items.slice(0, Math.max(0, limit)).map((item) => ({
    id: item.id,
    name: item.name,
    sku: item.sku,
    category: item.category,
    priceLabel: formatCatalogPrice(item.priceMinor, item.currency),
  }));
}
