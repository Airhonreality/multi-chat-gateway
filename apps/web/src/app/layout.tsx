import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { LayoutShell } from "./layout-shell";

export const metadata: Metadata = {
  title: `Agency Core — Bandeja de mensajería multicanal`,
  description: "Bandeja unificada de conversaciones multicanal",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="es">
      <body>
        <LayoutShell>{children}</LayoutShell>
      </body>
    </html>
  );
}
