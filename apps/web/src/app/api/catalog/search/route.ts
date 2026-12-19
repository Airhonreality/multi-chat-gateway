import { NextResponse, type NextRequest } from "next/server";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { CATALOG_QUICK_SEARCH_LIMIT, parseCatalogQuery, toCatalogPickerHits } from "@/lib/catalog-search";

/**
 * GET /api/catalog/search?q=… : búsqueda rápida de productos para el panel de contexto (CG-07, P-05).
 * Usa el mismo repositorio que /catalog (`container.catalog.search`) y el mismo permiso (inbox:read).
 * Responde { results } con precio ya formateado. En mock, sin productos cargados, devuelve [].
 */
export async function GET(request: NextRequest) {
  const guard = await requireSession(request, "inbox:read");
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const parsed = parseCatalogQuery(request.nextUrl.searchParams.get("q"));
  if (!parsed.ok) {
    // Sin texto de usuario aquí: el cliente traduce el código con strings.ts.
    return NextResponse.json({ error: { code: "INVALID_QUERY", reason: parsed.reason } }, { status: 400 });
  }

  const { container } = await getRuntime();
  const items = await container.catalog.search(session.organizationId, parsed.query, CATALOG_QUICK_SEARCH_LIMIT);
  return NextResponse.json({ results: toCatalogPickerHits(items, CATALOG_QUICK_SEARCH_LIMIT) });
}
