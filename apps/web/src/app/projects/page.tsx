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

interface Project {
  id: string;
  name: string;
  client: string;
  stage: "planned" | "active" | "paused" | "delivered";
}

const PROJECT_STAGE_VARIANT: Record<Project["stage"], "default" | "secondary" | "destructive" | "outline"> = {
  planned: "outline",
  active: "secondary",
  paused: "outline",
  delivered: "secondary",
};

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const session = await resolveSession(process.env, await headers());
  if (!session || !decideAccess(session, "inbox:read").allowed) {
    redirect("/acceso?next=" + encodeURIComponent("/projects"));
  }

  await getRuntime();

  const projects: Project[] = [
    { id: "1", name: "Reforma cocina", client: "Clientes Pérez", stage: "active" },
    { id: "2", name: "Oficina central", client: "Inmobiliaria Norte", stage: "planned" },
    { id: "3", name: "Local comercial", client: "Retail Sur", stage: "delivered" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{strings.projects.title}</h1>
          <p className="text-muted-foreground">{strings.projects.emptyDescription}</p>
        </div>
        <div className="flex w-full flex-col lg:flex-row lg:items-center gap-2 lg:gap-0">
          <Input placeholder={strings.projects.searchPlaceholder} className="w-full lg:w-72" />
          <Button variant="outline">{strings.projects.new}</Button>
        </div>
      </div>
      <Separator />
      <Card className="border border-border">
        <CardHeader>
          <CardTitle>{strings.projects.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr>
                  <th className="pb-2 font-medium text-muted-foreground">{strings.projects.table.name}</th>
                  <th className="pb-2 font-medium text-muted-foreground">{strings.projects.table.client}</th>
                  <th className="pb-2 font-medium text-muted-foreground">{strings.projects.table.status}</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((project) => (
                  <tr key={project.id} className="border-b border-border">
                    <td className="p-3">{project.name}</td>
                    <td className="p-3">{project.client}</td>
                    <td className="p-3">
                      <Badge variant={PROJECT_STAGE_VARIANT[project.stage]}>
                        {strings.projects.stage[project.stage]}
                      </Badge>
                    </td>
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
