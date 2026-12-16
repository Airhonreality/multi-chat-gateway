"use client";

import { useActionState, useId } from "react";
import { Button } from "@/components/ui/button";
import { strings } from "@/lib/strings";
import { ESTADO_INICIAL_ACCION, type AccionEstado } from "./state";

/*
 * Botón de acción con su estado. Muestra "Guardando…" mientras la acción corre, el resultado en una
 * región de estado y el error en una alerta con texto. El botón se deshabilita mientras espera.
 */

const T = strings.agentesPage;

export function AccionFormulario({
  accion,
  campos = {},
  etiqueta,
  deshabilitado = false,
  describidoPor,
  nombreAccesible,
}: {
  accion: (prev: AccionEstado, formData: FormData) => Promise<AccionEstado>;
  campos?: Record<string, string>;
  etiqueta: string;
  deshabilitado?: boolean;
  /** Id de un texto visible que explica por qué el botón está deshabilitado. */
  describidoPor?: string;
  /** Nombre del elemento al que se aplica (p. ej. el flujo). Se añade al nombre accesible del botón. */
  nombreAccesible?: string;
}) {
  const [estado, formAction, pendiente] = useActionState(accion, ESTADO_INICIAL_ACCION);
  const id = useId();
  return (
    <form action={formAction} className="flex flex-col items-start gap-1">
      {Object.entries(campos).map(([nombre, valor]) => (
        <input key={nombre} type="hidden" name={nombre} value={valor} />
      ))}
      <Button type="submit" variant="outline" size="sm" disabled={pendiente || deshabilitado} aria-describedby={describidoPor} aria-label={nombreAccesible ? `${etiqueta}: ${nombreAccesible}` : undefined}>
        {pendiente ? T.pending : etiqueta}
      </Button>
      <p id={`${id}-estado`} role="status" aria-live="polite" className="text-sm text-muted-foreground">
        {!pendiente && estado.ok ? estado.detail : null}
      </p>
      {!pendiente && !estado.ok && estado.error ? (
        <p role="alert" className="text-sm text-destructive">
          {estado.error}
        </p>
      ) : null}
    </form>
  );
}
