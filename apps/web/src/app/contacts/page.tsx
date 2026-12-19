import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { resolveSession } from "@/lib/auth/session";
import { decideAccess } from "@/lib/auth/guard";
import { strings } from "@/lib/strings";
import { nombreVisibleContacto } from "@/lib/contacto-nombre";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, PageHeader } from "@/components/ui/index";
import { Separator } from "@/components/ui/separator";

/** Mismo repositorio CRM que usa la búsqueda global (Cmd+K). Límite de filas de esta página. */
const LIST_LIMIT = 200;
const SEARCH_HINT_ID = "contacts-search-hint";

export const dynamic = "force-dynamic";

export default async function ContactsPage() {
  const session = await resolveSession(process.env, await headers());
  if (!session || !decideAccess(session, "inbox:read").allowed) {
    redirect("/acceso?next=" + encodeURIComponent("/contacts"));
  }

  const { container } = await getRuntime();
  const organizationId = session.organizationId;
  const [contacts, stages] = await Promise.all([
    container.crmContacts.listMatching(organizationId, {}, LIST_LIMIT),
    container.pipelineStages.listByOrganization(organizationId),
  ]);
  const stageNames = new Map(stages.map((stage) => [stage.id, stage.name]));

  return (
    <div className="space-y-6">
      <PageHeader
        title={strings.contacts.title}
        actions={
          <Input
            aria-label={strings.contacts.searchPlaceholder}
            aria-describedby={SEARCH_HINT_ID}
            placeholder={strings.contacts.searchPlaceholder}
            disabled
            className="w-full lg:w-72"
          />
        }
      />
      <p id={SEARCH_HINT_ID} className="text-sm text-muted-foreground">
        {strings.contacts.searchDisabledHint}
      </p>
      <Separator />
      <Card className="border border-border">
        <CardContent className="pt-6">
          {contacts.length === 0 ? (
            <EmptyState title={strings.contacts.emptyTitle} description={strings.contacts.emptyDescription} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.contacts.table.name}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.contacts.table.phone}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.contacts.table.email}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.contacts.table.status}</th>
                  </tr>
                </thead>
                <tbody>
                  {contacts.map((contact) => (
                    <tr key={contact.id} className="border-b border-border">
                      <td className="p-3">{nombreVisibleContacto(contact) || "—"}</td>
                      <td className="p-3">{contact.phoneE164 ?? "—"}</td>
                      <td className="p-3">{contact.email ?? "—"}</td>
                      <td className="p-3">
                        {(contact.stageId && stageNames.get(contact.stageId)) ?? strings.contacts.noStage}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {contacts.length === LIST_LIMIT ? (
                <p className="pt-3 text-xs text-muted-foreground">
                  {strings.contacts.limitHint.replace("{limit}", String(LIST_LIMIT))}
                </p>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
