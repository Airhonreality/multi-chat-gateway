"use client";

import { useActionState, useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { strings } from "@/lib/strings";
import { aprobarDispositivoAction } from "./actions";
import { FORMA_CODIGO, type DispositivoPendiente } from "./tarjeta-estado";

const T = strings.canales.baileys.tarjeta.aprobacion;

/** Resultado de aprobar un dispositivo (contrato de aprobarDispositivoAction). Sin secretos. */
export type ResultadoAprobacion = { ok: true } | { ok: false; error: string };

const INICIAL: ResultadoAprobacion = { ok: false, error: "" };

function horaLocal(iso: string): string {
  return new Date(iso).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
}

/**
 * Dispositivos que esperan aprobación. Muestra la referencia del dispositivo (REF-…), no el código: el código
 * solo aparece en la terminal del equipo que lo pide. La persona lo escribe y aprueba. Formulario de servidor:
 * sin JavaScript también funciona (el servidor valida el código). Al aprobar, relee la página.
 */
export function DispositivosPendientes({ pendientes }: { pendientes: ReadonlyArray<DispositivoPendiente> }) {
  return (
    <ul className="space-y-3">
      {pendientes.map((dispositivo) => (
        <li key={dispositivo.code} className="space-y-3 rounded-md border border-border p-3">
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">{T.referencia}</p>
            <p className="font-mono text-base font-semibold tracking-wide" data-testid="referencia-dispositivo">{dispositivo.code}</p>
            <p className="text-xs text-muted-foreground">{T.caduca.replace("{hora}", horaLocal(dispositivo.expiraAt))}</p>
          </div>
          <AprobarForm referencia={dispositivo.code} />
        </li>
      ))}
    </ul>
  );
}

function AprobarForm({ referencia }: { referencia: string }) {
  const router = useRouter();
  const campoId = useId();
  const [state, action, pending] = useActionState(aprobarDispositivoAction, INICIAL);
  const [codigo, setCodigo] = useState("");
  const valido = FORMA_CODIGO.test(codigo.trim());
  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state, router]);
  return (
    <form action={action} className="space-y-2" aria-label={`${T.aprobar} ${referencia}`}>
      <label htmlFor={campoId} className="block text-sm font-medium">{T.campoCodigo}</label>
      <p id={`${campoId}-ayuda`} className="text-xs text-muted-foreground">{T.escribeCodigo}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={campoId}
          name="code"
          autoComplete="off"
          spellCheck={false}
          placeholder={T.marcadorCodigo}
          value={codigo}
          onChange={(e) => setCodigo(e.target.value.toUpperCase())}
          aria-describedby={`${campoId}-ayuda`}
          aria-invalid={state.ok === false && state.error ? true : undefined}
          className="w-44 font-mono tracking-widest"
          maxLength={9}
          required
        />
        <Button type="submit" disabled={pending || state.ok || !valido}>
          {pending ? T.aprobando : T.aprobar}
        </Button>
      </div>
      {!state.ok && state.error ? (
        <p role="alert" className="text-sm text-destructive">{state.error}</p>
      ) : null}
      {state.ok ? <p role="status" className="text-sm text-success">{T.aprobado}</p> : null}
    </form>
  );
}
