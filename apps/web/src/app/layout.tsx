import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { headers } from "next/headers";
import { resolveSession } from "@/lib/auth/session";
import { accountIdentity } from "@/lib/auth/account";
import { cuentaActiva, leerNombreSeguro, type CuentaActiva } from "@/lib/auth/cuenta-activa";
import { nombreOrganizacionActiva } from "@/lib/auth/organizacion-activa";
import { LayoutShell, type AccountInfo } from "./layout-shell";

export const metadata: Metadata = {
  title: `Agency Core — Bandeja de mensajería multicanal`,
  description: "Bandeja unificada de conversaciones multicanal",
};

/**
 * Solo la identidad de la cuenta llega al cliente (rol, nombre y si puede cerrar sesión) para el menú y
 * la navegación, y la cuenta activa (correo, organización y rol) para el bloque fijo del layout. Se lee la
 * sesión UNA vez por petición (resolveSession) y de esa misma lectura salen ambos datos. La autorización
 * real sigue en cada página y en cada acción. Sin sesión (o si la lectura falla): sin nav ni bloque.
 */
async function readAccount(): Promise<{ account: AccountInfo | null; cuenta: CuentaActiva | null }> {
  try {
    const session = await resolveSession(process.env, await headers());
    // Nombre de la organización de esa misma sesión. Si la lectura falla, el bloque muestra el id.
    const nombre = session ? await leerNombreSeguro(() => nombreOrganizacionActiva(session.organizationId)) : null;
    return { account: accountIdentity(session), cuenta: cuentaActiva(session, nombre) };
  } catch {
    return { account: null, cuenta: null };
  }
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  const { account, cuenta } = await readAccount();
  return (
    <html lang="es">
      <body>
        <LayoutShell account={account} cuenta={cuenta}>{children}</LayoutShell>
      </body>
    </html>
  );
}
