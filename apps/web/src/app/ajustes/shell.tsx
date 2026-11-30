import type { ReactNode } from "react";

/** Marco común de las pantallas de administración de la instancia (canales e IA). */
export function Shell({ current, children }: { current: "canales" | "ia"; children: ReactNode }) {
  return (
    <main className="p-6 max-w-3xl mx-auto font-sans text-foreground">
      <nav aria-label="Administración" className="flex flex-wrap gap-4 mb-6">
        <a
          href="/canales"
          aria-current={current === "canales" ? "page" : undefined}
          className="text-sm font-medium text-muted-foreground [aria-current=page]:text-primary [aria-current=page]:underline"
        >
          Canales
        </a>
        <a
          href="/ajustes/ia"
          aria-current={current === "ia" ? "page" : undefined}
          className="text-sm font-medium text-muted-foreground [aria-current=page]:text-primary [aria-current=page]:underline"
        >
          IA
        </a>
      </nav>
      <h1 className="text-2xl font-semibold tracking-tight">
        {current === "canales" ? "Canales" : "Ajustes de IA"}
      </h1>
      {children}
    </main>
  );
}
