import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { resolveSession } from "@/lib/auth/session";
import { decideAccess } from "@/lib/auth/guard";
import { strings } from "@/lib/strings";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { EmptyState, PageHeader } from "@/components/ui/index";

/** Límite de filas de esta página. Si se alcanza, se avisa de que hay más proyectos. */
const LIST_LIMIT = 200;
const SEARCH_HINT_ID = "projects-search-hint";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const session = await resolveSession(process.env, await headers());
  if (!session || !decideAccess(session, "inbox:read").allowed) {
    redirect("/acceso?next=" + encodeURIComponent("/projects"));
  }

  const { container } = await getRuntime();
  const organizationId = session.organizationId;
  const [allProjects, stages] = await Promise.all([
    container.projects.listByOrganization(organizationId),
    container.pipelineStages.listByOrganization(organizationId),
  ]);
  const projects = allProjects.slice(0, LIST_LIMIT);
  const stageNames = new Map(stages.map((stage) => [stage.id, stage.name]));
  // Cliente = contacto vinculado al proyecto (CRM). Se resuelve por id para no depender del límite de la lista.
  const clientNames = new Map<string, string>();
  await Promise.all(
    [...new Set(projects.map((project) => project.contactId).filter((id): id is string => Boolean(id)))].map(
      async (contactId) => {
        const contact = await container.contacts.findById(contactId, organizationId);
        if (contact) clientNames.set(contactId, contact.displayName);
      },
    ),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={strings.projects.title}
        actions={
          <Input
            aria-label={strings.projects.searchPlaceholder}
            aria-describedby={SEARCH_HINT_ID}
            placeholder={strings.projects.searchPlaceholder}
            disabled
            className="w-full lg:w-72"
          />
        }
      />
      <p id={SEARCH_HINT_ID} className="text-sm text-muted-foreground">
        {strings.projects.searchDisabledHint}
      </p>
      <Separator />
      <Card className="border border-border">
        <CardContent className="pt-6">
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
                      <td className="p-3">
                        {(project.contactId && clientNames.get(project.contactId)) ?? strings.projects.noClient}
                      </td>
                      <td className="p-3">
                        <Badge variant="outline">
                          {(project.stageId && stageNames.get(project.stageId)) ?? strings.projects.noStage}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {allProjects.length > LIST_LIMIT ? (
                <p className="pt-3 text-xs text-muted-foreground">
                  {strings.projects.limitHint.replace("{limit}", String(LIST_LIMIT))}
                </p>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
