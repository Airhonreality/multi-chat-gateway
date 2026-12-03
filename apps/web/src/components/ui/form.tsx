"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Input } from "./input";
import { Label } from "./label";
import { Separator } from "./separator";

interface FormFieldProps extends React.HTMLAttributes<HTMLDivElement> {
  className?: string;
}
const FormField = React.forwardRef<HTMLDivElement, FormFieldProps>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("space-y-3", className)} {...props} />
  )
);
FormField.displayName = "FormField";

interface FormItemProps extends React.HTMLAttributes<HTMLDivElement> {
  className?: string;
  separator?: boolean;
  children?: React.ReactNode;
}
const FormItem = React.forwardRef<HTMLDivElement, FormItemProps>(
  ({ className, separator = true, children, ...props }, ref) => (
    <div ref={ref} className={cn("mb-4", className)} {...props}>
      {separator && <Separator orientation="horizontal" className="my-2" />}
      {children}
    </div>
  )
);
FormItem.displayName = "FormItem";

interface FormLabelProps extends React.LabelHTMLAttributes<HTMLLabelElement> {
  className?: string;
}
const FormLabel = React.forwardRef<HTMLLabelElement, FormLabelProps>(
  ({ className, ...props }, ref) => (
    <Label
      ref={ref}
      className={cn("mb-1 block text-sm font-medium leading-none", className)}
      {...props}
    />
  )
);
FormLabel.displayName = "FormLabel";

interface FormControlProps extends React.HTMLAttributes<HTMLDivElement> {
  className?: string;
}
/** Contenedor del control. El borde lo pone el propio control (`Input`, `SelectTrigger`), no este contenedor. */
const FormControl = React.forwardRef<HTMLDivElement, FormControlProps>(
  ({ className, children, ...props }, ref) => (
    <div ref={ref} className={cn("mt-2", className)} {...props}>
      {children ?? <Input />}
    </div>
  )
);
FormControl.displayName = "FormControl";

interface FormMessageProps extends React.HTMLAttributes<HTMLDivElement> {
  /** `default`: texto de ayuda (no se anuncia). `destructive`: error del campo (`role="alert"`). */
  variant?: "default" | "destructive";
  className?: string;
}
const variants = {
  default: "text-muted-foreground",
  destructive: "text-destructive",
};
/**
 * Ayuda o error bajo un campo. Asigna `id` y úsalo en `aria-describedby` del control. El error lleva
 * `role="alert"`; la ayuda no, para no anunciar texto estático.
 */
const FormMessage = React.forwardRef<HTMLDivElement, FormMessageProps>(
  ({ className, variant = "default", ...props }, ref) => (
    <div
      ref={ref}
      role={variant === "destructive" ? "alert" : undefined}
      className={cn("text-sm leading-snug", variants[variant], className)}
      {...props}
    />
  )
);
FormMessage.displayName = "FormMessage";

/**
 * Lleva el foco al primer campo inválido (`aria-invalid="true"`) cuando llega un resultado de error.
 * Pasa `state.fields` como `trigger`: cambia de identidad en cada respuesta de la acción.
 */
function useFocusFirstInvalid(
  formRef: React.RefObject<HTMLFormElement | null>,
  trigger: unknown,
) {
  React.useEffect(() => {
    if (!trigger) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [formRef, trigger]);
}

export {
  FormField,
  FormItem,
  FormLabel,
  FormControl,
  FormMessage,
  useFocusFirstInvalid,
};
