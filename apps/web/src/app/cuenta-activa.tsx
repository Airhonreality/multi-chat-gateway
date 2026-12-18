import type { CuentaActiva } from "@/lib/auth/cuenta-activa";
import { strings } from "@/lib/strings";

/**
 * Bloque fijo de la cuenta activa (pie de la barra lateral y del menú móvil): correo, organización (nombre,
 * o su id si el nombre no se pudo leer) y rol de la sesión, visibles sin abrir ningún menú. Sin sesión no
 * renderiza nada.
 */
export function CuentaActivaBloque({ cuenta }: { cuenta: CuentaActiva | null }) {
  if (!cuenta) return null;
  const { id, nombre } = cuenta.organizacion;
  return (
    <section aria-label={strings.cuentaActiva.titulo} className="mt-auto space-y-1 border-t border-border px-4 py-3 text-xs">
      <p className="truncate font-semibold" title={cuenta.correo ?? undefined}>
        {cuenta.correo ?? strings.cuentaActiva.sinCorreo}
      </p>
      <p className="truncate text-muted-foreground">
        {strings.cuentaActiva.organizacion}:{" "}
        {nombre ? <span className="font-semibold text-foreground">{nombre}</span> : <span className="font-mono">{id}</span>}
      </p>
      {nombre ? (
        <p className="truncate font-mono text-[10px] text-muted-foreground" title={id}>
          {strings.cuentaActiva.idOrganizacion}: {id}
        </p>
      ) : null}
      <p className="text-muted-foreground">
        {strings.cuentaActiva.rol}: {strings.account.roles[cuenta.rol]}
      </p>
    </section>
  );
}
