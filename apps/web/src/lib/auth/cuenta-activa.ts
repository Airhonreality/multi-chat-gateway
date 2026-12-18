import type { Role } from "./policy";
import type { Session } from "./types";

/**
 * Datos de la cuenta activa que muestra el bloque fijo del layout: correo, organización y rol. Salen
 * solo de la sesión ya resuelta por resolveSession; no hay consulta propia ni segunda fuente de verdad.
 */
export interface CuentaActiva {
  /** Correo de la cuenta. `null` si la sesión no lo trae (mock, o correo vacío). */
  correo: string | null;
  /** Organización activa de la membresía (id). La sesión no trae el nombre de la organización. */
  organizacionId: string;
  rol: Role;
}

/** Cuenta activa a partir de la sesión. Sin sesión: null (el bloque no se muestra). */
export function cuentaActiva(session: Session | null): CuentaActiva | null {
  if (!session) return null;
  const correo = typeof session.email === "string" ? session.email.trim() : "";
  return {
    correo: correo.length > 0 ? correo : null,
    organizacionId: session.organizationId,
    rol: session.role,
  };
}
