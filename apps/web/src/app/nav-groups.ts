import * as React from "react";
import { can, type Permission, type Role } from "@/lib/auth/policy";
import { strings } from "@/lib/strings";
import { Building2, HeartPulse, LayoutDashboard, Mail, Settings, Smartphone, Users } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  /** Permiso que exige la página de destino. Si la sesión no lo tiene, el ítem se OCULTA (no se deshabilita). */
  permission: Permission;
}

export interface NavGroup {
  id: string;
  label: string;
  items: ReadonlyArray<NavItem>;
}

/**
 * Navegación agrupada por tarea (2.3). El permiso de cada ítem coincide con el que comprueba su página
 * (`inbox:read` o `admin:manage`), así que nunca aparece un enlace que luego redirige o niega.
 * Catálogo es de lectura: va con "Operar" para que el operador no vea un grupo con un único ítem (NAV-02).
 */
export const NAV_GROUPS: ReadonlyArray<NavGroup> = [
  {
    id: "nav-operar",
    label: strings.nav.groupOperate,
    items: [
      { href: "/inbox", label: strings.nav.inbox, icon: Mail, permission: "inbox:read" },
      { href: "/contacts", label: strings.nav.contacts, icon: Users, permission: "inbox:read" },
      { href: "/projects", label: strings.nav.projects, icon: LayoutDashboard, permission: "inbox:read" },
      { href: "/catalog", label: strings.nav.catalog, icon: Building2, permission: "inbox:read" },
    ],
  },
  {
    id: "nav-configurar",
    label: strings.nav.groupConfigure,
    items: [
      { href: "/canales", label: strings.nav.channels, icon: Smartphone, permission: "admin:manage" },
      { href: "/settings", label: strings.nav.settings, icon: Settings, permission: "admin:manage" },
    ],
  },
  {
    id: "nav-admin",
    label: strings.nav.groupAdmin,
    items: [{ href: "/admin/health", label: strings.nav.health, icon: HeartPulse, permission: "admin:manage" }],
  },
];

/** Grupos con los ítems que el rol puede ver. Sin rol, no hay navegación. */
export function visibleGroups(role: Role | null, groups: ReadonlyArray<NavGroup> = NAV_GROUPS): ReadonlyArray<NavGroup> {
  if (!role) return [];
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => can(role, item.permission)),
    }))
    .filter((group) => group.items.length > 0);
}

/** Etiqueta visible del rol en el menú de cuenta. */
export function cuentaEtiqueta(role: Role): string {
  return strings.account.roles[role];
}
