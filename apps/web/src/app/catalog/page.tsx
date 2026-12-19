import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { resolveSession } from "@/lib/auth/session";
import { decideAccess } from "@/lib/auth/guard";
import { strings } from "@/lib/strings";
import { formatCatalogPrice } from "@/lib/catalog-price";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, PageHeader } from "@/components/ui/index";
import { Separator } from "@/components/ui/separator";

/** Límite de filas de esta página. Si se alcanza, se avisa de que hay más productos. */
const LIST_LIMIT = 200;
const SEARCH_HINT_ID = "catalog-search-hint";

export const dynamic = "force-dynamic";

export default async function CatalogPage() {
  const session = await resolveSession(process.env, await headers());
  if (!session || !decideAccess(session, "inbox:read").allowed) {
    redirect("/acceso?next=" + encodeURIComponent("/catalog"));
  }

  const { container } = await getRuntime();
  // Mismo repositorio que consulta el asistente. Con consulta vacía devuelve todo el catálogo.
  const products = await container.catalog.search(session.organizationId, "", LIST_LIMIT);

  return (
    <div className="space-y-6">
      <PageHeader
        title={strings.catalog.title}
        actions={
          <Input
            aria-label={strings.catalog.searchPlaceholder}
            aria-describedby={SEARCH_HINT_ID}
            placeholder={strings.catalog.searchPlaceholder}
            disabled
            className="w-full lg:w-72"
          />
        }
      />
      <p id={SEARCH_HINT_ID} className="text-sm text-muted-foreground">
        {strings.catalog.searchDisabledHint}
      </p>
      <Separator />
      <Card className="border border-border">
        <CardContent className="pt-6">
          {products.length === 0 ? (
            <EmptyState
              title={strings.catalog.emptyTitle}
              description={strings.catalog.emptyDescription}
              action={
                <Button variant="outline" asChild>
                  <Link href="/sources">{strings.catalog.emptyAction}</Link>
                </Button>
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.catalog.table.name}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.catalog.table.sku}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.catalog.table.price}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.catalog.table.category}</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((product) => (
                    <tr key={product.id} className="border-b border-border">
                      <td className="p-3">{product.name}</td>
                      <td className="p-3">{product.sku ?? "—"}</td>
                      <td className="p-3">
                        {formatCatalogPrice(product.priceMinor, product.currency) ?? strings.catalog.noPrice}
                      </td>
                      <td className="p-3">{product.category ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {products.length === LIST_LIMIT ? (
                <p className="pt-3 text-xs text-muted-foreground">
                  {strings.catalog.limitHint.replace("{limit}", String(LIST_LIMIT))}
                </p>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
