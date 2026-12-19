import type { Role } from "./policy";
import type { Session } from "./types";

/** Nombre visible: sin espacios sobrantes. Vacío o no texto se trata como ausente (null). */
export function displayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  return name.length > 0 ? name : null;
}

/** Lo que el menú de cuenta necesita del servidor. Sin datos de sesión más allá de rol, nombre y cierre. */
export interface AccountIdentity {
  role: Role;
  name: string | null;
  /** Solo con Better Auth (live). El mock no tiene cuenta que cerrar. */
  canSignOut: boolean;
}

/** Identidad del menú a partir de la sesión ya resuelta (una sola lectura por petición). Sin sesión: null. */
export function accountIdentity(session: Session | null): AccountIdentity | null {
  if (!session) return null;
  return {
    role: session.role,
    name: session.name ?? null,
    canSignOut: session.source === "better-auth",
  };
}
