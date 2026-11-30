"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Badge } from "./badge";

interface AlertProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "destructive" | "success" | "warning" | "info";
  className?: string;
  title?: string;
  description?: string;
}

const variants = {
  default: "bg-primary text-primary-foreground border-border",
  destructive: "bg-destructive text-destructive-foreground border-border",
  success: "bg-secondary text-secondary-foreground border-border",
  warning: "bg-accent text-accent-foreground border-border",
  info: "bg-muted text-muted-foreground border-border",
};

const Alert = React.forwardRef<HTMLDivElement, AlertProps>(
  ({ className, variant = "default", title, description, ...props }, ref) => {
    return (
      <div
        ref={ref}
        role="alert"
        className={cn(
          "relative rounded-lg border p-4",
          variants[variant],
          className
        )}
        {...props}
      >
        {variant !== "default" && (
          <Badge
            variant={
              variant === "destructive" ? "destructive" : variant === "warning" ? "outline" : "outline"
            }
            className="mb-2 inline-block"
          >
            {variant}
          </Badge>
        )}
        {title && <AlertTitle>{title}</AlertTitle>}
        {description && <AlertDescription>{description}</AlertDescription>}
      </div>
    );
  }
);
Alert.displayName = "Alert";

interface AlertTitleProps extends React.HTMLAttributes<HTMLHeadingElement> {
  className?: string;
}
const AlertTitle = React.forwardRef<HTMLHeadingElement, AlertTitleProps>(
  ({ className, ...props }, ref) => (
    <h5
      ref={ref}
      className={cn("font-semibold leading-none", className)}
      {...props}
    />
  )
);
AlertTitle.displayName = "AlertTitle";

interface AlertDescriptionProps extends React.HTMLAttributes<HTMLDivElement> {
  className?: string;
}
const AlertDescription = React.forwardRef<HTMLDivElement, AlertDescriptionProps>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      className={cn("text-sm leading-none", className)}
      {...props}
    />
  )
);
AlertDescription.displayName = "AlertDescription";

export { Alert, AlertTitle, AlertDescription };
