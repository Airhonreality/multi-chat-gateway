"use client";

import { useActionState, useEffect, useState } from "react";
import { INITIAL_STATE, type ActionState } from "@/app/setup/state";
import { SECRET_DEFINITIONS, type SecretName } from "./catalog";
import { ErrorText } from "./error-text";

/* Formulario compartido de secretos de nivel 1 (setup, canales e IA). Ningún valor vuelve al cliente. */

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
  // Tras guardar, el valor sale del estado del formulario: React lo reflejaría en el atributo value del HTML.
  useEffect(() => {
    if (state.ok && state.fingerprint) setValue("");
  }, [state]);
  const def = SECRET_DEFINITIONS[name];
  const id = `secret-${name.replace(/\./g, "-")}`;
  return (
    <form action={action} aria-label={def.label} data-secret={name}>
      <input type="hidden" name="name" value={name} />
      {extra.map(([key, val]) => (
        <input key={key} type="hidden" name={key} value={val} />
      ))}
      <p style={{ margin: "4px 0" }}>
        <strong>{def.label}</strong>{" "}
        {configured ? (
          <span data-state="configurado">
            · Configurado (huella {fingerprint}, clave v{keyVersion})
          </span>
        ) : (
          <span data-state="pendiente">· Pendiente</span>
        )}
      </p>
      <p style={{ margin: "4px 0", fontSize: 13 }}>{def.help}</p>
      <label htmlFor={id}>Valor</label>{" "}
      <input
        id={id}
        name="value"
        type="password"
        autoComplete="off"
        maxLength={def.maxLength}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />{" "}
      <button type="submit" name="intent" value="probe" disabled={pending || value.length === 0}>
        Probar
      </button>{" "}
      <button type="submit" name="intent" value="save" disabled={pending || value.length === 0}>
        Guardar
      </button>
      {state.ok && state.detail ? (
        <p role="status" data-result="ok" style={{ margin: "4px 0" }}>
          {state.detail}
          {state.fingerprint ? ` Guardado con huella ${state.fingerprint}.` : ""}
        </p>
      ) : null}
      <ErrorText state={state} />
    </form>
  );
}
