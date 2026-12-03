import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { resolveSession } from "@/lib/auth/session";
import { decideAccess } from "@/lib/auth/guard";
import { strings } from "@/lib/strings";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, PageHeader } from "@/components/ui/index";
import { Separator } from "@/components/ui/separator";

interface Product {
  id: string;
  name: string;
  sku: string;
  price: string;
  category: string;
  status: string;
}

export const dynamic = "force-dynamic";

export default async function CatalogPage() {
  const session = await resolveSession(process.env, await headers());
  if (!session || !decideAccess(session, "inbox:read").allowed) {
    redirect("/acceso?next=" + encodeURIComponent("/catalog"));
  }

  await getRuntime();

  const products: Product[] = [];

  return (
    <div className="space-y-6">
      <PageHeader
        title={strings.catalog.title}
        actions={
          <>
            <Input placeholder={strings.catalog.searchPlaceholder} className="w-full lg:w-72" />
            <Badge variant="outline">{strings.common.comingSoon}</Badge>
          </>
        }
      />
      <Separator />
      <Card className="border border-border">
        <CardHeader>
          <CardTitle>{strings.catalog.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {products.length === 0 ? (
            <EmptyState title={strings.catalog.emptyTitle} description={strings.catalog.emptyDescription} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.catalog.table.name}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.catalog.table.sku}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.catalog.table.price}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.catalog.table.category}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.catalog.table.status}</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((product) => (
                    <tr key={product.id} className="border-b border-border">
                      <td className="p-3">{product.name}</td>
                      <td className="p-3">{product.sku}</td>
                      <td className="p-3">{product.price}</td>
                      <td className="p-3">{product.category}</td>
                      <td className="p-3">{product.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
