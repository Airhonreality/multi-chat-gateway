import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { resolveSession } from "@/lib/auth/session";
import { decideAccess } from "@/lib/auth/guard";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { PAGE_TITLE_CLASS } from "@/components/ui/control-size";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { destinoSinPermiso } from "@/lib/permiso-redireccion";
import {
  FormControl,
  FormField,
  FormLabel,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { PersonasSection } from "./personas/section";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const dynamic = "force-dynamic";

export default async function SettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const session = await resolveSession(process.env, await headers());
  if (!session) redirect("/acceso?next=" + encodeURIComponent("/settings"));
  // Sin permiso no se sirve nada de admin: se lleva a la bandeja con el motivo (NAV-03, CG-30).
  if (!decideAccess(session, "admin:manage").allowed) redirect(destinoSinPermiso());

  await getRuntime();

  const params = await searchParams;
  const saved = typeof params.saved === "string" && params.saved === "1";

  async function save(formData: FormData) {
    "use server";
    const actingSession = await resolveSession(process.env, await headers());
    if (!actingSession || !decideAccess(actingSession, "admin:manage").allowed) {
      redirect("/acceso?next=" + encodeURIComponent("/settings"));
    }
    redirect("/settings?saved=1");
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className={PAGE_TITLE_CLASS}>{strings.settings.title}</h1>
        </div>
      </div>
      <Separator />
      {saved ? (
        <Alert variant="success">
          <AlertTitle>{strings.settings.saved}</AlertTitle>
          <AlertDescription>{strings.settings.savedDescription}</AlertDescription>
        </Alert>
      ) : null}
      <Card className="border border-border max-w-md">
        <CardHeader>
          <CardTitle>{strings.settings.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <form action={save}>
            <FormField>
              <FormLabel>{strings.settings.instanceName}</FormLabel>
              <FormControl>
                <Input name="instanceName" defaultValue="Agencia local" />
              </FormControl>
            </FormField>
            <FormField>
              <FormLabel htmlFor="settings-tz">{strings.settings.timezone}</FormLabel>
              <FormControl>
                <Select name="timezone" defaultValue="UTC">
                  <SelectTrigger id="settings-tz">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectLabel>{strings.settings.timezone}</SelectLabel>
                      <SelectItem value="UTC">UTC</SelectItem>
                      <SelectItem value="America/Mexico_City">Ciudad de México</SelectItem>
                      <SelectItem value="America/Bogota">Bogotá</SelectItem>
                      <SelectItem value="America/Argentina/Buenos_Aires">Buenos Aires</SelectItem>
                      <SelectItem value="Europe/Madrid">Madrid</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </FormControl>
            </FormField>
            <FormField>
              <FormLabel htmlFor="settings-lang">{strings.settings.language}</FormLabel>
              <FormControl>
                <Select name="language" defaultValue="es">
                  <SelectTrigger id="settings-lang">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectLabel>{strings.settings.language}</SelectLabel>
                      <SelectItem value="es">Español</SelectItem>
                      <SelectItem value="en">Inglés</SelectItem>
                      <SelectItem value="pt">Portugués</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </FormControl>
            </FormField>
            <Button type="submit">{strings.settings.save}</Button>
          </form>
        </CardContent>
      </Card>
      <Separator />
      <PersonasSection />
    </div>
  );
}
