import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { resolveSession } from "@/lib/auth/session";
import { getRuntime } from "@/lib/runtime";
import { LoginForm } from "./login-form";

/**
 * Página de acceso (E12, hallazgo B). El formulario entra con Better Auth (live). Si ya hay sesión de
 * aplicación, vuelve a la bandeja. No redirige en mock sin sesión: así no hay bucle con /inbox.
 * En live con la instalación sin completar muestra un aviso neutral con enlace a /setup.
 */
export const dynamic = "force-dynamic";

function safeNext(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate && candidate.startsWith("/") && !candidate.startsWith("//") ? candidate : "/inbox";
}

/**
 * Aviso de instalación pendiente. Si la configuración o la base no están disponibles, la página
 * sigue mostrando el formulario sin aviso: el inicio de sesión responde con su propio código de error.
 */
async function isInstallationPending(): Promise<boolean> {
  try {
    const runtime = await getRuntime();
    if (runtime.mode !== "live") return false;
    return (await runtime.container.instance.getInstallation())?.status !== "completed";
  } catch {
    return false;
  }
}

export default async function AccesoPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await resolveSession(process.env, await headers());
  if (session) redirect("/inbox");
  const params = await searchParams;
  const installationPending = await isInstallationPending();
  const motivo = Array.isArray(params.motivo) ? params.motivo[0] : params.motivo;
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <LoginForm
        next={safeNext(params.next)}
        installationPending={installationPending}
        sessionExpired={motivo === "caducada"}
      />
    </div>
  );
}
