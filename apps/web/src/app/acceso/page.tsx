import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { resolveSession } from "@/lib/auth/session";
import { getRuntime } from "@/lib/runtime";
import { pendingPasswordChangeUserId } from "@/lib/auth/better-auth";
import { destinoSinOrganizacion, MOTIVO_ORGANIZACION_EXISTENTE, primerUso } from "@/lib/first-use";
import { LoginForm } from "./login-form";
import { mostrarEnlaceRegistro } from "./auth-errors";

/**
 * Página de acceso (E12, hallazgo B). El formulario entra con Better Auth (live). Si ya hay sesión de
 * aplicación, vuelve a la bandeja. No redirige en mock sin sesión: así no hay bucle con /inbox.
 * En live sin ninguna organización redirige a /registro (primer uso). Con la instalación a medias
 * (owner_created, herencia del asistente) muestra un aviso neutral con enlace a /setup.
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

/** Si la base no responde, la página sigue mostrando el formulario (el inicio de sesión dará su propio error). */
async function primerUsoSeguro() {
  try {
    return await primerUso();
  } catch {
    return "con_organizacion" as const;
  }
}

export default async function AccesoPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // D-02: con contraseña temporal pendiente, el único destino es el cambio obligatorio.
  if (await pendingPasswordChangeUserId(await headers())) redirect("/cambiar-contrasena");
  const session = await resolveSession(process.env, await headers());
  if (session) redirect("/inbox");
  const params = await searchParams;
  const motivo = Array.isArray(params.motivo) ? params.motivo[0] : params.motivo;
  const estado = await primerUsoSeguro();
  const destino = destinoSinOrganizacion(estado);
  if (destino) redirect(destino);
  const installationPending = await isInstallationPending();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <LoginForm
        next={safeNext(params.next)}
        installationPending={installationPending}
        sessionExpired={motivo === "caducada"}
        organizationExists={motivo === MOTIVO_ORGANIZACION_EXISTENTE}
        showRegisterLink={mostrarEnlaceRegistro(estado)}
      />
    </div>
  );
}
