import type { ReactNode } from "react";
import { strings } from "@/lib/strings";
import { PAGE_TITLE_CLASS } from "@/components/ui/control-size";

/** Marco común de las pantallas de administración de la instancia (canales e IA). */
export function Shell({ current, children }: { current: "canales" | "ia"; children: ReactNode }) {
  return (
    <div className="p-6 max-w-3xl mx-auto font-sans text-foreground">
      <nav aria-label={strings.adminNav.label} className="flex flex-wrap gap-4 mb-6">
        <a
          href="/canales"
          aria-current={current === "canales" ? "page" : undefined}
          className="text-sm font-medium text-muted-foreground aria-[current=page]:text-primary aria-[current=page]:underline"
        >
          {strings.adminNav.channels}
        </a>
        <a
          href="/ajustes/ia"
          aria-current={current === "ia" ? "page" : undefined}
          className="text-sm font-medium text-muted-foreground aria-[current=page]:text-primary aria-[current=page]:underline"
        >
          {strings.adminNav.ai}
        </a>
      </nav>
      <h1 className={PAGE_TITLE_CLASS}>
        {current === "canales" ? strings.adminNav.channels : strings.aiSettings.title}
      </h1>
      {children}
    </div>
  );
}
