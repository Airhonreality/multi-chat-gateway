"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { INITIAL_STATE, type ActionState } from "@/app/setup/state";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormLabel } from "@/components/ui/form";
import { SECRET_DEFINITIONS, type SecretName } from "./catalog";

/*
 * Formulario compartido de secretos de nivel 1 (setup, canales e IA). Ningún valor vuelve al cliente.
 * Etiqueta visible, ayuda bajo el campo, error con role="alert" enlazado por aria-describedby y foco
 * al campo cuando la acción devuelve un error.
 */
const COPY = strings.secrets;

export interface SecretFormProps {
  name: SecretName;
  configured: boolean;
  fingerprint: string | null;
  keyVersion: number | null;
  /** Acción de servidor que prueba (intent=probe) o prueba y guarda (intent=save). */
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  /** Campos extra que la acción necesita (p. ej. el id del canal), como pares [nombre, valor]. */
  extra?: Array<[string, string]>;
}

/**
 * Formulario de un secreto de nivel 1. Dos botones: "Probar" (no guarda) y "Guardar" (prueba y
 * guarda cifrado). El valor se conserva en el formulario tras la respuesta; nunca se muestra.
 */
export function SecretForm({ name, configured, fingerprint, keyVersion, action: serverAction, extra = [] }: SecretFormProps) {
  const [state, action, pending] = useActionState(serverAction, INITIAL_STATE);
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  // Tras guardar, el valor sale del estado del formulario: React lo reflejaría en el atributo value del HTML.
  useEffect(() => {
    if (state.ok && state.fingerprint) setValue("");
  }, [state]);
  // Foco al campo cuando llega un error (es el único campo del formulario).
  useEffect(() => {
    if (!state.ok && (state.error || state.fields)) inputRef.current?.focus();
  }, [state]);
  const def = SECRET_DEFINITIONS[name];
  const id = `secret-${name.replace(/\./g, "-")}`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const hasError = Boolean(!state.ok && state.error);
  return (
    <form action={action} aria-label={def.label} data-secret={name}>
      <input type="hidden" name="name" value={name} />
      {extra.map(([key, val]) => (
        <input key={key} type="hidden" name={key} value={val} />
      ))}
      <p className="my-1">
        <strong>{def.label}</strong>{" "}
        {configured ? (
          <span data-state="configurado">
            · {COPY.configuredDetail.replace("{fingerprint}", fingerprint ?? "").replace("{keyVersion}", String(keyVersion ?? ""))}
          </span>
        ) : (
          <span data-state="pendiente">· {COPY.pending}</span>
        )}
      </p>
      <p id={helpId} className="my-1 text-sm">{def.help}</p>
      <FormLabel htmlFor={id} className="mt-2">{COPY.value}</FormLabel>
      <Input
        ref={inputRef}
        id={id}
        name="value"
        type="password"
        autoComplete="off"
        maxLength={def.maxLength}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-invalid={hasError || undefined}
        aria-describedby={hasError ? `${helpId} ${errorId}` : helpId}
        className="mt-1 max-w-md"
      />
      <p className="my-1 text-sm text-muted-foreground">{COPY.valueHelp}</p>
      <div className="mt-2 flex gap-2">
        <Button type="submit" name="intent" value="probe" variant="outline" disabled={pending || value.length === 0}>
          {COPY.probe}
        </Button>
        <Button type="submit" name="intent" value="save" disabled={pending || value.length === 0}>
          {COPY.save}
        </Button>
      </div>
      {state.ok && state.detail ? (
        <p role="status" data-result="ok" className="my-1">
          {state.detail}
          {state.fingerprint ? ` ${COPY.savedFingerprint.replace("{fingerprint}", state.fingerprint)}` : ""}
        </p>
      ) : null}
      {hasError ? (
        <p id={errorId} role="alert" className="my-1 text-destructive">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
