import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { resolveSession } from "@/lib/auth/session";
import { decideAccess } from "@/lib/auth/guard";
import { strings } from "@/lib/strings";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { EmptyState, PageHeader } from "@/components/ui/index";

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

  const projects: Project[] = [];

  return (
    <div className="space-y-6">
      <PageHeader
        title={strings.projects.title}
        actions={
          <>
            <Input placeholder={strings.projects.searchPlaceholder} className="w-full lg:w-72" />
            <Badge variant="outline">{strings.common.comingSoon}</Badge>
          </>
        }
      />
      <Separator />
      <Card className="border border-border">
        <CardHeader>
          <CardTitle>{strings.projects.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {projects.length === 0 ? (
            <EmptyState title={strings.projects.emptyTitle} description={strings.projects.emptyDescription} />
          ) : (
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
          )}
        </CardContent>
      </Card>
    </div>
  );
}
