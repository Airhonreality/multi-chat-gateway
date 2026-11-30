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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetClose, SheetContent, SheetOverlay, SheetTrigger } from "@/components/ui/sheet";
import {
  Activity,
  Building2,
  Circle,
  LayoutDashboard,
  Mail,
  Menu,
  Settings,
  Users,
  X,
} from "lucide-react";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
}

const NAV_ITEMS: ReadonlyArray<NavItem> = [
  { href: "/inbox", label: strings.nav.inbox, icon: Mail },
  { href: "/contacts", label: strings.nav.contacts, icon: Users },
  { href: "/catalog", label: strings.nav.catalog, icon: Building2 },
  { href: "/projects", label: strings.nav.projects, icon: LayoutDashboard },
  { href: "/sources", label: strings.nav.sources, icon: Activity },
  { href: "/settings", label: strings.nav.settings, icon: Settings },
  { href: "/health", label: strings.nav.health, icon: Circle },
];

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

function NavList({ pathname }: { pathname: string }) {
  return (
    <nav role="navigation" aria-label="Navegación principal" className="flex flex-col gap-1 px-3 py-4">
      {NAV_ITEMS.map((item) => (
        <NavLink key={item.label} item={item} isActive={pathname === item.href} />
      ))}
      <Separator className="my-3" />
    </nav>
  );
}

function UserMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label="Cuenta de usuario">
          <Avatar className="h-8 w-8" status="online">
            <AvatarFallback>{strings.app.logoInitials}</AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[220px]">
        <div className="flex items-center gap-2 px-2 py-1.5">
          <span className="text-sm font-medium">{strings.app.logoInitials}</span>
          <Badge variant="secondary" className="text-[10px] leading-none">
            En línea
          </Badge>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem>Perfil</DropdownMenuItem>
        <DropdownMenuItem>Configuración</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem>Cerrar sesión</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Navbar({ sidebarOpen, setSidebarOpen }: { sidebarOpen: boolean; setSidebarOpen: (open: boolean) => void }) {
  const pathname = usePathname();
  return (
    <nav className="fixed top-0 left-0 right-0 z-40 border-b border-border bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/60" aria-label="Encabezado principal">
      <div className="flex items-center justify-between px-4 lg:px-6 h-14">
        <div className="flex items-center gap-3 lg:gap-4">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setSidebarOpen(true)} aria-label="Abrir menú de navegación">
            <Menu className="h-5 w-5" />
          </Button>
          <Avatar className="h-9 w-9">
            <AvatarFallback>{strings.app.logoInitials}</AvatarFallback>
          </Avatar>
          <span className="hidden sm:block font-semibold tracking-tight">{strings.app.title}</span>
        </div>
        <div className="flex items-center gap-2 lg:gap-4">
          <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="hidden sm:block" aria-label="Cuenta de usuario">
                <Avatar className="h-8 w-8" status="online">
                  <AvatarFallback>{strings.app.logoInitials}</AvatarFallback>
                </Avatar>
              </Button>
            </SheetTrigger>
            <SheetOverlay />
            <SheetContent className="lg:hidden fixed inset-y-0 left-0 z-50 w-[280px] bg-background border-r border-border shadow-xl">
              <div className="flex items-center justify-between px-4 py-4 border-b border-border">
                <span className="font-semibold">{strings.app.title}</span>
                <SheetClose asChild>
                  <Button variant="ghost" size="icon" className="absolute right-2 top-2 z-10" aria-label="Cerrar menú de navegación">
                    <X className="h-5 w-5" />
                  </Button>
                </SheetClose>
              </div>
              <NavList pathname={pathname} />
              <div className="mx-4 mt-4 border-t border-border pt-4">
                <UserMenu />
              </div>
            </SheetContent>
          </Sheet>
          <UserMenu />
        </div>
      </div>
    </nav>
  );
}

export function LayoutShell({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [sidebarOpen, setSidebarOpen] = React.useState(false);

  return (
    <div className="min-h-screen bg-background">
      <Navbar sidebarOpen={sidebarOpen} setSidebarOpen={setSidebarOpen} />
      <div className="pt-14 min-h-screen">
        <aside className="fixed inset-y-0 left-0 z-20 flex w-64 flex-col border-r border-border bg-background hidden lg:block" role="navigation" aria-label="Navegación principal">
          <NavList pathname={usePathname()} />
        </aside>
        <main className="overflow-y-auto p-4 lg:p-6 lg:pl-64 min-h-full">{children}</main>
      </div>
    </div>
  );
}
