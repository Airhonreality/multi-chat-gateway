"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { strings } from "@/lib/strings";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { AutoSyncOnOpen } from "@/components/sync/auto-sync-on-open";
import { Sheet, SheetClose, SheetContent, SheetOverlay, SheetTitle } from "@/components/ui/sheet";
import type { CuentaActiva } from "@/lib/auth/cuenta-activa";
import { CuentaActivaBloque } from "./cuenta-activa";
import { can, type Permission, type Role } from "@/lib/auth/policy";
import {
  Activity,
  Building2,
  HeartPulse,
  LayoutDashboard,
  Mail,
  Menu,
  Settings,
  Smartphone,
  User,
  Users,
  X,
} from "lucide-react";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  /** Permiso que exige la página de destino. Si la sesión no lo tiene, el ítem se OCULTA (no se deshabilita). */
  permission: Permission;
}

interface NavGroup {
  id: string;
  label: string;
  items: ReadonlyArray<NavItem>;
}

/**
 * Navegación agrupada por tarea (2.3). El permiso de cada ítem coincide con el que comprueba su página
 * (`inbox:read` o `admin:manage`), así que nunca aparece un enlace que luego redirige o niega.
 */
const NAV_GROUPS: ReadonlyArray<NavGroup> = [
  {
    id: "nav-operar",
    label: strings.nav.groupOperate,
    items: [
      { href: "/inbox", label: strings.nav.inbox, icon: Mail, permission: "inbox:read" },
      { href: "/contacts", label: strings.nav.contacts, icon: Users, permission: "inbox:read" },
      { href: "/projects", label: strings.nav.projects, icon: LayoutDashboard, permission: "inbox:read" },
    ],
  },
  {
    id: "nav-configurar",
    label: strings.nav.groupConfigure,
    items: [
      { href: "/canales", label: strings.nav.channels, icon: Smartphone, permission: "admin:manage" },
      { href: "/sources", label: strings.nav.sources, icon: Activity, permission: "admin:manage" },
      { href: "/catalog", label: strings.nav.catalog, icon: Building2, permission: "inbox:read" },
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
function visibleGroups(role: Role | null): ReadonlyArray<NavGroup> {
  if (!role) return [];
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => can(role, item.permission)),
  })).filter((group) => group.items.length > 0);
}

function NavLink({ item, isActive }: { item: NavItem; isActive: boolean }) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      className={cn(
        "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
        isActive
          ? "bg-accent text-accent-foreground"
          : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
      )}
      aria-current={isActive ? "page" : undefined}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      {item.label}
    </Link>
  );
}

/** Único <nav> de navegación. Se monta en la barra lateral (escritorio) o en el Sheet (móvil), nunca en ambos a la vez. */
function NavList({ pathname, groups }: { pathname: string; groups: ReadonlyArray<NavGroup> }) {
  return (
    <nav aria-label={strings.nav.mainLabel} className="flex flex-col gap-1 px-3 py-4">
      {groups.map((group, index) => (
        <div key={group.id} role="group" aria-labelledby={group.id} className="flex flex-col gap-1">
          <p id={group.id} className={cn("px-3 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground", index > 0 ? "pt-4" : "")}>
            {group.label}
          </p>
          {group.items.map((item) => (
            <NavLink key={item.href} item={item} isActive={pathname === item.href} />
          ))}
        </div>
      ))}
      <Separator className="my-3" />
    </nav>
  );
}

/** Control de cuenta: el único del encabezado. No muestra nombre ni estado porque la sesión no los expone. */
function UserMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={strings.account.button}>
          <Avatar className="h-8 w-8">
            <AvatarFallback>
              <User className="h-4 w-4" aria-hidden="true" />
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[220px]">
        <DropdownMenuLabel>{strings.account.menuLabel}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled>{strings.account.signOutSoon}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Navbar({ setSidebarOpen, hasNav }: { setSidebarOpen: (open: boolean) => void; hasNav: boolean }) {
  return (
    <header className="fixed top-0 left-0 right-0 z-40 border-b border-border bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/60">
      <div className="flex items-center justify-between px-4 lg:px-6 h-14">
        <div className="flex items-center gap-3 lg:gap-4">
          {hasNav ? (
            <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setSidebarOpen(true)} aria-label={strings.nav.openMenu}>
              <Menu className="h-5 w-5" aria-hidden="true" />
            </Button>
          ) : null}
          <Avatar className="h-9 w-9">
            <AvatarFallback>{strings.app.logoInitials}</AvatarFallback>
          </Avatar>
          <span className="hidden sm:block font-semibold tracking-tight">{strings.app.title}</span>
        </div>
        <div className="flex items-center gap-2 lg:gap-4">
          <AutoSyncOnOpen />
          <UserMenu />
        </div>
      </div>
    </header>
  );
}

export function LayoutShell({
  children,
  role,
  cuenta,
}: Readonly<{
  children: React.ReactNode;
  /** Rol de la sesión (resuelto en el servidor). `null` sin sesión: no hay navegación. */
  role: Role | null;
  /** Correo, organización y rol de la sesión (resueltos en el servidor). `null` sin sesión: no hay bloque. */
  cuenta: CuentaActiva | null;
}>) {
  const [sidebarOpen, setSidebarOpen] = React.useState(false);
  const pathname = usePathname();
  const groups = visibleGroups(role);
  const hasNav = groups.length > 0;

  return (
    <div className="min-h-screen bg-background">
      <Navbar setSidebarOpen={setSidebarOpen} hasNav={hasNav} />
      {hasNav ? (
        <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
          <SheetOverlay />
          <SheetContent className="lg:hidden fixed inset-y-0 left-0 z-50 w-[280px] bg-background border-r border-border shadow-xl">
            <SheetTitle className="sr-only">{strings.nav.mobileTitle}</SheetTitle>
            <div className="flex items-center justify-between px-4 py-4 border-b border-border">
              <span className="font-semibold">{strings.app.title}</span>
              <SheetClose asChild>
                <Button variant="ghost" size="icon" aria-label={strings.nav.closeMenu}>
                  <X className="h-5 w-5" aria-hidden="true" />
                </Button>
              </SheetClose>
            </div>
            <NavList pathname={pathname} groups={groups} />
            <CuentaActivaBloque cuenta={cuenta} />
          </SheetContent>
        </Sheet>
      ) : null}
      <div className="pt-14 min-h-screen">
        {hasNav ? (
          <aside className="fixed inset-y-0 left-0 z-20 hidden w-64 flex-col border-r border-border bg-background lg:flex">
            <NavList pathname={pathname} groups={groups} />
            <CuentaActivaBloque cuenta={cuenta} />
          </aside>
        ) : null}
        <main className={cn("overflow-y-auto p-4 lg:p-6 min-h-full", hasNav ? "lg:pl-64" : "")}>{children}</main>
      </div>
    </div>
  );
}
