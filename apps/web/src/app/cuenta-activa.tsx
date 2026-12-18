import type { CuentaActiva } from "@/lib/auth/cuenta-activa";
import { strings } from "@/lib/strings";

/**
 * Bloque fijo de la cuenta activa (pie de la barra lateral y del menú móvil): correo, organización y rol
 * de la sesión, visibles sin abrir ningún menú. Sin sesión no renderiza nada.
 */
export function CuentaActivaBloque({ cuenta }: { cuenta: CuentaActiva | null }) {
  if (!cuenta) return null;
  return (
    <section
      aria-label={strings.cuentaActiva.titulo}
      className="mt-auto space-y-1 border-t border-border px-4 py-3 text-xs"
    >
      <p className="truncate font-semibold" title={cuenta.correo ?? undefined}>
        {cuenta.correo ?? strings.cuentaActiva.sinCorreo}
      </p>
      <p className="truncate text-muted-foreground">
        {strings.cuentaActiva.organizacion}: <span className="font-mono">{cuenta.organizacionId}</span>
      </p>
      <p className="text-muted-foreground">
        {strings.cuentaActiva.rol}: {strings.cuentaActiva.roles[cuenta.rol]}
      </p>
    </section>
  );
}
