import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { adminGate } from "@/lib/secrets/admin";

/**
 * Sin permiso de administración, redirige a la bandeja antes del `loading.tsx` de la sección. Si la
 * comprobación fuera solo de la página, la redirección llegaría ya en streaming y la respuesta sería 200.
 * La página sigue comprobando su propio estado (anónimo, no disponible).
 */
export default async function CanalesLayout({ children }: { children: ReactNode }) {
  const gate = await adminGate();
  if (gate.kind === "forbidden") redirect("/inbox");
  return children;
}
