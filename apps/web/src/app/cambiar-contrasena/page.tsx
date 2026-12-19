import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { pendingPasswordChangeUserId } from "@/lib/auth/better-auth";
import { ChangePasswordForm } from "./form";

/**
 * /cambiar-contrasena (D-02): página del cambio obligatorio. Sin cambio pendiente no hay nada que hacer
 * aquí: se manda a /acceso, que lleva a la bandeja si hay sesión.
 */
export const dynamic = "force-dynamic";

export default async function CambiarContrasenaPage() {
  const userId = await pendingPasswordChangeUserId(await headers());
  if (!userId) redirect("/acceso");
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <ChangePasswordForm />
    </div>
  );
}
