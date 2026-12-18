import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { headers } from "next/headers";
import { resolveSession } from "@/lib/auth/session";
import { cuentaActiva, type CuentaActiva } from "@/lib/auth/cuenta-activa";
import { LayoutShell } from "./layout-shell";

export const metadata: Metadata = {
  title: `Agency Core — Bandeja de mensajería multicanal`,
  description: "Bandeja unificada de conversaciones multicanal",
};

/**
 * Solo el rol y la cuenta activa (correo, organización y rol) llegan al cliente: el rol oculta los ítems de
 * navegación que la sesión no puede usar, y la cuenta activa alimenta el bloque fijo del pie. Se lee la
 * sesión UNA vez por petición. La autorización real sigue en cada página y en cada acción. Sin sesión (o
 * si la lectura falla): sin nav ni bloque.
 */
async function readSesionVisible() {
  try {
    const session = await resolveSession(process.env, await headers());
    return { role: session?.role ?? null, cuenta: cuentaActiva(session) };
  } catch {
    return { role: null, cuenta: null };
  }
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  const { role, cuenta } = await readSesionVisible();
  return (
    <html lang="es">
      <body>
        <LayoutShell role={role} cuenta={cuenta}>{children}</LayoutShell>
      </body>
    </html>
  );
}
