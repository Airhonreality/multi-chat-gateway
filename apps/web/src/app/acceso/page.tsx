import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { resolveSession } from "@/lib/auth/session";
import { LoginForm } from "./login-form";
import { Card, CardContent } from "@/components/ui/card";

/**
 * Página de acceso (E12, hallazgo B). El formulario entra con Better Auth (live). Si ya hay sesión de
 * aplicación, vuelve a la bandeja. No redirige en mock sin sesión: así no hay bucle con /inbox.
 */
export const dynamic = "force-dynamic";

function safeNext(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate && candidate.startsWith("/") && !candidate.startsWith("//") ? candidate : "/inbox";
}

export default async function AccesoPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await resolveSession(process.env, await headers());
  if (session) redirect("/inbox");
  const params = await searchParams;
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full sm:w-[400px]">
        <CardContent className="p-6 sm:p-8">
          <LoginForm next={safeNext(params.next)} />
        </CardContent>
      </Card>
    </div>
  );
}
