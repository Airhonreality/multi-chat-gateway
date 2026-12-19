import { redirect } from "next/navigation";

/**
 * /sources ya no es una página: la sincronización vive en la tarjeta de cada canal, en /canales. Se redirige
 * para que los enlaces antiguos sigan llevando a la pantalla correcta.
 */
export default function SourcesPage() {
  redirect("/canales");
}
