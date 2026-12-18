import type { Role } from "./policy";
import type { Session } from "./types";

/**
 * Datos de la cuenta activa que muestra el bloque fijo del layout: correo, organización y rol. El id de la
 * organización y el rol salen de la sesión ya resuelta por resolveSession. El nombre de la organización se
 * lee aparte, en el mismo servidor, con leerNombreSeguro: si esa lectura falla, el bloque muestra el id.
 */
export interface CuentaActiva {
  /** Correo de la cuenta. `null` si la sesión no lo trae (mock, o correo vacío). */
  correo: string | null;
  organizacion: {
    /** Id de la organización activa de la membresía. Siempre viene de la sesión. */
    id: string;
    /** Nombre de la organización leído de la base. `null` si no se pudo leer: el bloque muestra el id. */
    nombre: string | null;
  };
  rol: Role;
}

/** Texto sin espacios sobrantes. Vacío o que no es texto: null. */
function textoOpcional(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const limpio = valor.trim();
  return limpio.length > 0 ? limpio : null;
}

/** Cuenta activa a partir de la sesión y del nombre ya leído. Sin sesión: null (el bloque no se muestra). */
export function cuentaActiva(session: Session | null, nombreOrganizacion: string | null = null): CuentaActiva | null {
  if (!session) return null;
  return {
    correo: textoOpcional(session.email),
    organizacion: { id: session.organizationId, nombre: textoOpcional(nombreOrganizacion) },
    rol: session.role,
  };
}

/**
 * Ejecuta una lectura del nombre de la organización y degrada a null si falla (base caída, error de
 * configuración...). Así una avería de lectura nunca rompe la página: el bloque sigue mostrando el id.
 */
export async function leerNombreSeguro(leer: () => Promise<string | null>): Promise<string | null> {
  try {
    return textoOpcional(await leer());
  } catch {
    return null;
  }
}
