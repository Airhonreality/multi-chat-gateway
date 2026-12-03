import * as React from "react";
import { cn } from "@/lib/utils";

interface ProgressProps extends Omit<React.ProgressHTMLAttributes<HTMLProgressElement>, "value" | "max"> {
  /** Valor actual, entre 0 y `max`. */
  value: number;
  max?: number;
  className?: string;
}

/**
 * Barra de progreso sobre el elemento nativo `<progress>` (rol progressbar implícito, sin estilos
 * inline). Requiere `aria-label` o un `aria-labelledby` en el uso.
 */
const Progress = React.forwardRef<HTMLProgressElement, ProgressProps>(
  ({ className, value, max = 100, ...props }, ref) => {
    const clamped = Math.min(Math.max(value, 0), max);
    return (
      <progress
        ref={ref}
        value={clamped}
        max={max}
        className={cn(
          "block h-2 w-full appearance-none overflow-hidden rounded-full bg-muted",
          "[&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-muted",
          "[&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary",
          "[&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-primary",
          className,
        )}
        {...props}
      />
    );
  },
);
Progress.displayName = "Progress";

export { Progress };
