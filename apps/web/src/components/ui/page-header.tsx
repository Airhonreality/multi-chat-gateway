import * as React from "react";
import { cn } from "@/lib/utils";
import { PAGE_TITLE_CLASS } from "./control-size";

/**
 * Cabecera de página (2.1): único `h1` con la escala de títulos, descripción opcional y acciones a la
 * derecha (en móvil se apilan debajo).
 */
export interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  className?: string;
}

export function PageHeader({ title, description, actions, className }: PageHeaderProps) {
  return (
    <div className={cn("flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between", className)}>
      <div className="space-y-1">
        <h1 className={PAGE_TITLE_CLASS}>{title}</h1>
        {description ? <p className="text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
