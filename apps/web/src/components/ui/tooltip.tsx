"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

interface TooltipContextValue {
  id: string;
  contentId: string;
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

const TooltipContext = React.createContext<TooltipContextValue | null>(null);

function useTooltip() {
  const ctx = React.useContext(TooltipContext);
  if (!ctx) {
    throw new Error("useTooltip must be used within a <Tooltip>");
  }
  return ctx;
}

interface TooltipProps {
  children: React.ReactNode;
  defaultOpen?: boolean;
}

export function Tooltip({ children, defaultOpen = false }: TooltipProps) {
  const [open, setOpen] = React.useState(defaultOpen);
  const id = React.useId();
  const contentId = `${id}-content`;

  return (
    <span
      data-tooltip-id={id}
      className="relative inline-block"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      <TooltipContext.Provider value={{ id, contentId, open, setOpen }}>
        {children}
      </TooltipContext.Provider>
    </span>
  );
}
Tooltip.displayName = "Tooltip";

interface TooltipTriggerProps extends React.ComponentPropsWithoutRef<"span"> {
  children: React.ReactElement;
}

export function TooltipTrigger({ children, ...props }: TooltipTriggerProps) {
  const { contentId, open } = useTooltip();
  return React.cloneElement(
    children as React.ReactElement<React.ComponentPropsWithoutRef<"span">>,
    {
      ...props,
      "aria-describedby": open ? contentId : undefined,
    }
  );
}
TooltipTrigger.displayName = "TooltipTrigger";

interface TooltipContentProps extends React.ComponentPropsWithoutRef<"div"> {
  side?: "top" | "bottom" | "left" | "right";
}

export function TooltipContent(
  { className, side = "top", ...props }: TooltipContentProps
) {
  const { open, contentId } = useTooltip();
  if (!open) {
    return null;
  }

  const positions = {
    top: "bottom-full left-1/2 -translate-x-1/2 mb-1.5",
    bottom: "top-full left-1/2 -translate-x-1/2 mt-1.5",
    left: "right-full top-1/2 -translate-y-1/2 mr-1.5",
    right: "left-full top-1/2 -translate-y-1/2 ml-1.5",
  };

  return (
    <div
      id={contentId}
      role="tooltip"
      className={cn(
        "absolute z-50 max-w-[220px] rounded-md border border-border bg-popover text-popover-foreground px-3 py-2 text-xs font-medium shadow-md animate-in fade-in zoom-in duration-100",
        positions[side],
        className
      )}
      {...props}
    />
  );
}
TooltipContent.displayName = "TooltipContent";
