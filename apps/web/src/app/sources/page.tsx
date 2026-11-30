import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { resolveSession } from "@/lib/auth/session";
import { decideAccess } from "@/lib/auth/guard";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";

interface Source {
  id: string;
  name: string;
  type: "rest" | "sheets" | "csv";
  state: "synced" | "pending" | "error";
  lastSync: string;
}

const SOURCE_TYPE_LABEL: Record<Source["type"], string> = {
  rest: strings.sources.type.rest,
  sheets: strings.sources.type.sheets,
  csv: strings.sources.type.csv,
};

const SOURCE_STATE_VARIANT: Record<Source["state"], "default" | "secondary" | "destructive" | "outline"> = {
  synced: "secondary",
  pending: "outline",
  error: "destructive",
};

export const dynamic = "force-dynamic";

export default async function SourcesPage() {
  const session = await resolveSession(process.env, await headers());
  if (!session || !decideAccess(session, "admin:manage").allowed) {
    redirect("/acceso?next=" + encodeURIComponent("/sources"));
  }

  await getRuntime();

  const sources: Source[] = [
    { id: "1", name: "API de pedidos", type: "rest", state: "synced", lastSync: "Hace 15 min" },
    { id: "2", name: "Hoja de clientes", type: "sheets", state: "pending", lastSync: strings.common.emptyValue },
    { id: "3", name: "Export CSV", type: "csv", state: "error", lastSync: "Hace 2 días" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{strings.sources.title}</h1>
          <p className="text-muted-foreground">{strings.sources.emptyDescription}</p>
        </div>
        <div className="flex w-full flex-col lg:flex-row lg:items-center gap-2 lg:gap-0">
          <Input placeholder={strings.sources.searchPlaceholder} className="w-full lg:w-72" />
          <Button variant="outline">{strings.sources.new}</Button>
        </div>
      </div>
      <Separator />
      <Card className="border border-border">
        <CardHeader>
          <CardTitle>{strings.sources.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr>
                  <th className="pb-2 font-medium text-muted-foreground">{strings.sources.table.name}</th>
                  <th className="pb-2 font-medium text-muted-foreground">{strings.sources.table.type}</th>
                  <th className="pb-2 font-medium text-muted-foreground">{strings.sources.table.state}</th>
                  <th className="pb-2 font-medium text-muted-foreground">{strings.sources.table.lastSync}</th>
                </tr>
              </thead>
              <tbody>
                {sources.map((source) => (
                  <tr key={source.id} className="border-b border-border">
                    <td className="p-3">{source.name}</td>
                    <td className="p-3">
                      <Badge variant="outline">{SOURCE_TYPE_LABEL[source.type]}</Badge>
                    </td>
                    <td className="p-3">
                      <Badge variant={SOURCE_STATE_VARIANT[source.state]}>
                        {strings.sources.state[source.state]}
                      </Badge>
                    </td>
                    <td className="p-3">{source.lastSync}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
