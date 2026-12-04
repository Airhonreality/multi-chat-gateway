import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { destinoSinOrganizacion, primerUso } from "@/lib/first-use";
import { resolveSession } from "@/lib/auth/session";
import { decideAccess } from "@/lib/auth/guard";
import { strings } from "@/lib/strings";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardTitle } from "@/components/ui/card";

export const dynamic = "force-dynamic";

export default async function Page() {
  const runtime = await getRuntime();
  const session = await resolveSession(process.env, await headers());

  if (runtime.mode === "live") {
    // Primer uso: sin ninguna organización, la raíz lleva al formulario de /registro.
    const destino = destinoSinOrganizacion(await primerUso());
    if (destino) redirect(destino);
    const installation = await runtime.container.instance.getInstallation();
    if (installation?.status !== "completed") redirect("/setup");
    if (decideAccess(session, "inbox:read").allowed) redirect("/inbox");
    redirect("/acceso");
  }

  if (session) redirect("/inbox");

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background p-4 sm:p-8">
      <Card className="w-full max-w-lg">
        <CardContent className="p-8 sm:p-10">
          <div className="flex items-center gap-2 mb-6">
            <Badge variant="outline">{strings.app.homeSubtitle}</Badge>
          </div>
          <CardTitle className="mb-2 text-center">{strings.app.title}</CardTitle>
          <p className="text-center text-muted-foreground mb-8">
            {strings.home.description}
          </p>
          <Alert variant="info">
            <AlertTitle>{strings.home.mockTitle}</AlertTitle>
            <AlertDescription>
              {strings.home.mockBody}
            </AlertDescription>
          </Alert>
          <div className="flex flex-col sm:flex-row gap-3 justify-center mt-8">
            <Button asChild className="w-full sm:w-auto">
              <a href="/inbox" className="w-full sm:w-auto">
                {strings.home.goToInbox}
              </a>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
