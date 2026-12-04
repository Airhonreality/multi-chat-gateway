import { redirect } from "next/navigation";
import { destinoRegistro, primerUso } from "@/lib/first-use";
import { RegistroForm } from "./registro-form";

/**
 * /registro (primer uso). Mientras no exista ninguna organización muestra el formulario de primera
 * organización y primer usuario. Cuando ya existe una, la ruta se cierra y manda a /acceso con un aviso.
 */
export const dynamic = "force-dynamic";

export default async function RegistroPage() {
  const destino = destinoRegistro(await primerUso());
  if (destino) redirect(destino);
  return <RegistroForm />;
}
