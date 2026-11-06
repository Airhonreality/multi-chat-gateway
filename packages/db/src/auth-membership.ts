import { sql } from "drizzle-orm";
import type { Db } from "./connection";

/** Membresía activa de un usuario, tal como la devuelve `app_membership_for_user` (migración 0003). */
export interface AuthMembershipRow {
  membershipId: string;
  organizationId: string;
  /** Valor de `membership_role` ('owner' | 'agent' | 'viewer'). El mapa a roles de aplicación está en apps/web. */
  role: string;
}

/**
 * Membresías activas del usuario. Usa la conexión de servicio: la sesión se resuelve antes de que
 * exista contexto de organización, y la función SECURITY DEFINER es la única vía de lectura.
 * Sin membresías, la lista está vacía (el usuario no accede a ninguna organización).
 */
export async function findActiveMembershipsForUser(
  db: Pick<Db, "execute">,
  userId: string,
): Promise<AuthMembershipRow[]> {
  const res = await db.execute<{ membership_id: string; organization_id: string; role: string }>(
    sql`select membership_id, organization_id, role from app_membership_for_user(${userId})`,
  );
  return res.rows.map((row) => ({
    membershipId: row.membership_id,
    organizationId: row.organization_id,
    role: row.role,
  }));
}
