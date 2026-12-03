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

interface Contact {
  id: string;
  name: string;
  phone: string;
  email: string;
  company: string;
  status: string;
}

export const dynamic = "force-dynamic";

export default async function ContactsPage() {
  const session = await resolveSession(process.env, await headers());
  if (!session || !decideAccess(session, "inbox:read").allowed) {
    redirect("/acceso?next=" + encodeURIComponent("/contacts"));
  }

  await getRuntime();

  const contacts: Contact[] = [];

  return (
    <div className="space-y-6">
      <PageHeader
        title={strings.contacts.title}
        actions={
          <>
            <Input placeholder={strings.contacts.searchPlaceholder} className="w-full lg:w-72" />
            <Badge variant="outline">{strings.common.comingSoon}</Badge>
          </>
        }
      />
      <Separator />
      <Card className="border border-border">
        <CardHeader>
          <CardTitle>{strings.contacts.title}</CardTitle>
        </CardHeader>
        <CardContent>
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
                    <th className="pb-2 font-medium text-muted-foreground">{strings.contacts.table.company}</th>
                    <th className="pb-2 font-medium text-muted-foreground">{strings.contacts.table.status}</th>
                  </tr>
                </thead>
                <tbody>
                  {contacts.map((contact) => (
                    <tr key={contact.id} className="border-b border-border">
                      <td className="p-3">{contact.name}</td>
                      <td className="p-3">{contact.phone}</td>
                      <td className="p-3">{contact.email}</td>
                      <td className="p-3">{contact.company}</td>
                      <td className="p-3">{contact.status}</td>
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
