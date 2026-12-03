import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/** Estado de carga (2.2). Anuncia el texto a lectores de pantalla; el icono es decorativo. */
export interface LoadingStateProps {
  label: string;
  className?: string;
}

export function LoadingState({ label, className }: LoadingStateProps) {
  return (
    <div role="status" aria-live="polite" className={cn("flex items-center gap-2 py-6 text-sm text-muted-foreground", className)}>
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
