import { LoadingState } from "@/components/ui/loading-state";
import { strings } from "@/lib/strings";

/** Estado de carga instantáneo de la ruta (Server Component). Mismo patrón que el resto de listas (2.2). */
export default function Loading() {
  return (
    <div className="mx-auto max-w-5xl">
      <LoadingState label={strings.status.loading} />
    </div>
  );
}
