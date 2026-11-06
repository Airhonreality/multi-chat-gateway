/**
 * Paginación por cursor determinista (keyset). El orden de un listado es (sortAt desc, id desc):
 * la página siguiente son los elementos estrictamente posteriores al último visto. No usa
 * desplazamientos, así que una escritura entre dos páginas no repite ni salta elementos ajenos.
 *
 * `sortAt` se compara con precisión de milisegundos en todas las implementaciones (la base trunca
 * con date_trunc('milliseconds')), para que el cursor leído en JS coincida con la fila.
 */

export interface PageCursor {
  sortAt: Date;
  id: string;
}

export interface PageRequest {
  /** Entero entre 1 y MAX_PAGE_LIMIT. */
  limit: number;
  /** Último elemento de la página anterior. Sin cursor, es la primera página. */
  after?: PageCursor | null;
}

export const MAX_PAGE_LIMIT = 500;

/** Valida una petición de página. Lanza si el límite no es un entero razonable. */
export function assertPageRequest(page: PageRequest): void {
  if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > MAX_PAGE_LIMIT) {
    throw new Error(`limit de página fuera de rango (1 a ${MAX_PAGE_LIMIT}): ${page.limit}`);
  }
}

/** Cursor de un elemento para pedir la página siguiente. */
export function cursorOf(item: { id: string }, sortAt: Date): PageCursor {
  return { sortAt, id: item.id };
}

/**
 * Aplica el orden y el cursor a una lista ya filtrada por organización. Lo usan las
 * implementaciones en memoria; la base aplica la misma regla con SQL.
 */
export function keysetPage<T>(
  rows: readonly T[],
  key: (row: T) => PageCursor,
  page?: PageRequest,
): T[] {
  const sorted = [...rows].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    const byTime = kb.sortAt.getTime() - ka.sortAt.getTime();
    if (byTime !== 0) return byTime;
    return kb.id < ka.id ? -1 : kb.id > ka.id ? 1 : 0;
  });
  if (!page) return sorted;
  assertPageRequest(page);
  const after = page.after;
  const from = after
    ? sorted.filter((row) => {
        const k = key(row);
        const t = k.sortAt.getTime();
        const a = after.sortAt.getTime();
        return t < a || (t === a && k.id < after.id);
      })
    : sorted;
  return from.slice(0, page.limit);
}
