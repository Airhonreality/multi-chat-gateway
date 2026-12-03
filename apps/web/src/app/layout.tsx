import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { headers } from "next/headers";
import { resolveSession } from "@/lib/auth/session";
import { LayoutShell } from "./layout-shell";

export const metadata: Metadata = {
  title: `Agency Core — Bandeja de mensajería multicanal`,
  description: "Bandeja unificada de conversaciones multicanal",
};

/**
 * Solo el rol llega al cliente, para ocultar los ítems de navegación que la sesión no puede usar. La
 * autorización real sigue en cada página y en cada acción. Sin sesión (o si la lectura falla): sin nav.
 */
async function readNavRole() {
  try {
    const session = await resolveSession(process.env, await headers());
    return session?.role ?? null;
  } catch {
    return null;
  }
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  const role = await readNavRole();
  return (
    <html lang="es">
      <body>
        <LayoutShell role={role}>{children}</LayoutShell>
      </body>
    </html>
  );
}
