import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { resolveSession } from "@/lib/auth/session";
import { decideAccess } from "@/lib/auth/guard";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{strings.contacts.title}</h1>
          <p className="text-muted-foreground">{strings.contacts.emptyDescription}</p>
        </div>
        <div className="flex w-full flex-col lg:flex-row lg:items-center gap-2 lg:gap-0">
          <Input placeholder={strings.contacts.searchPlaceholder} className="w-full lg:w-72" />
          <Button variant="outline">{strings.contacts.new}</Button>
        </div>
      </div>
      <Separator />
      <Card className="border border-border">
        <CardHeader>
          <CardTitle>{strings.contacts.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {contacts.length === 0 ? (
            <Alert variant="info">
              <AlertTitle>{strings.contacts.emptyTitle}</AlertTitle>
              <AlertDescription>{strings.contacts.emptyDescription}</AlertDescription>
            </Alert>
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
