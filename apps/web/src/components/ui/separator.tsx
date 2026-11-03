"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

interface SeparatorProps extends React.HTMLAttributes<HTMLHRElement> {
  className?: string;
  orientation?: "horizontal" | "vertical";
  decorative?: boolean;
}

const Separator = React.forwardRef<HTMLHRElement, SeparatorProps>(
  ({ className, orientation = "horizontal", decorative = false, ...props }, ref) => {
    return (
      <hr
        ref={ref}
        className={cn(
          "relative flex w-full bg-border border-[var(--border)] border",
          orientation === "horizontal" ? "h-[1px]" : "w-[1px]",
          className
        )}
        aria-orientation={orientation}
        aria-hidden={decorative}
        {...props}
      />
    );
  }
);
Separator.displayName = "Separator";

export { Separator };
