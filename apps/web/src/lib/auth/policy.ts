/**
 * RBAC mínimo de E12 (hallazgo B). Dos roles de aplicación:
 *
 * - `admin`: todo, incluida la administración de la instancia (`/admin/health`, simulación de
 *   entrada, que solo existe fuera de producción).
 * - `operador`: bandeja, CRM y realtime de su organización. No administra la instancia.
 *
 * La membresía de base (`owner`, `agent`, `viewer` en `memberships`) se traduce a estos roles
 * en `MEMBERSHIP_ROLE_MAP`. `viewer` se traduce a `null`: sin rol de aplicación, sin acceso.
 * Ver `docs/decisions/e12-seguridad.md`.
 */

export const ROLES = ["admin", "operador"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  /** Leer bandeja, CRM y canales de realtime de la organización de la sesión. */
  "inbox:read",
  /** Mutar conversaciones, borradores, mensajes y etapas del CRM. */
  "inbox:operate",
  /** Acciones de administración de la instancia. */
  "admin:manage",
  /** Invitar operadores y restablecer su contraseña (D-02). Solo propietario. */
  "people:manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const GRANTS: Record<Role, ReadonlySet<Permission>> = {
  admin: new Set<Permission>(["inbox:read", "inbox:operate", "admin:manage", "people:manage"]),
  operador: new Set<Permission>(["inbox:read", "inbox:operate"]),
};

export function can(role: Role, permission: Permission): boolean {
  return GRANTS[role].has(permission);
}

export function parseRole(value: unknown): Role | null {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value) ? (value as Role) : null;
}

/** Traducción de `membership_role` (base de datos) a rol de aplicación. */
export const MEMBERSHIP_ROLE_MAP: Record<string, Role | null> = {
  owner: "admin",
  agent: "operador",
  viewer: null,
};
