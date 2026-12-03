import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Estados parcial (algo se cargó, algo falta) y de éxito (2.2). Mismo esquema que `EmptyState`,
 * con tono por token semántico (`warning`, `success`), nunca por color de paleta.
 */
interface StatusStateProps {
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

const TONE = {
  partial: "border-warning/40 bg-warning/10",
  success: "border-success/40 bg-success/10",
} as const;

function StatusState({ tone, title, description, action, className }: StatusStateProps & { tone: keyof typeof TONE }) {
  return (
    <div role="status" className={cn("flex flex-col gap-3 rounded-lg border p-4", TONE[tone], className)}>
      <div className="space-y-1">
        <p className="font-semibold">{title}</p>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div>{action}</div> : null}
    </div>
  );
}

export function PartialState(props: StatusStateProps) {
  return <StatusState tone="partial" {...props} />;
}

export function SuccessState(props: StatusStateProps) {
  return <StatusState tone="success" {...props} />;
}
