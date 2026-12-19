"use client";

import { useActionState, useState } from "react";
import { inviteOperatorAction, resetOperatorPasswordAction } from "./actions";
import { INITIAL_PEOPLE_FORM_STATE, type PeopleFormState } from "./state";
import { strings } from "@/lib/strings";
import { FormControl, FormField, FormLabel } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

const COPY = strings.people;

type Issued = NonNullable<PeopleFormState["issued"]>;

/**
 * Contraseña temporal recién generada. Se muestra una sola vez: al recargar la página o enviar otra
 * acción, el estado desaparece y la contraseña no se vuelve a mostrar.
 */
function TemporaryPasswordPanel({ issued }: { issued: Issued }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await globalThis.navigator.clipboard.writeText(issued.temporaryPassword);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <Alert variant="success" role="status">
      <AlertTitle>{issued.kind === "invite" ? COPY.invitedTitle : COPY.resetTitle}</AlertTitle>
      <AlertDescription>
        <p>{COPY.issuedNote}</p>
        <p>
          {COPY.temporaryPassword}: <code data-testid="temporary-password" className="font-mono">{issued.temporaryPassword}</code>
        </p>
        <Button type="button" variant="outline" size="sm" onClick={copy} className="mt-2">
          {copied ? COPY.copied : COPY.copy}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function FormErrorAlert({ error }: { error?: string }) {
  if (!error) return null;
  return (
    <Alert variant="destructive" role="alert">
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  );
}

/** Alta de operador: nombre y correo. El propietario es el único que ve este formulario. */
export function InviteOperatorForm() {
  const [state, action, pending] = useActionState(inviteOperatorAction, INITIAL_PEOPLE_FORM_STATE);
  return (
    <div className="space-y-4">
      <form action={action} aria-label={COPY.inviteTitle} className="space-y-4">
        <FormField>
          <FormLabel htmlFor="persona-nombre">{COPY.inviteName}</FormLabel>
          <FormControl>
            <Input id="persona-nombre" name="name" required autoComplete="off" maxLength={80} />
          </FormControl>
        </FormField>
        <FormField>
          <FormLabel htmlFor="persona-correo">{COPY.inviteEmail}</FormLabel>
          <FormControl>
            <Input id="persona-correo" name="email" type="email" required autoComplete="off" maxLength={254} />
          </FormControl>
        </FormField>
        <p className="text-sm text-muted-foreground">{COPY.inviteHelp}</p>
        <Button type="submit" disabled={pending}>
          {COPY.inviteSubmit}
        </Button>
      </form>
      <FormErrorAlert error={state.error} />
      {state.issued ? <TemporaryPasswordPanel issued={state.issued} /> : null}
    </div>
  );
}

/** Restablecer la contraseña de un operador desde su fila. */
export function ResetPasswordForm({ membershipId, name }: { membershipId: string; name: string }) {
  const [state, action, pending] = useActionState(resetOperatorPasswordAction, INITIAL_PEOPLE_FORM_STATE);
  return (
    <div className="space-y-2">
      <form action={action}>
        <input type="hidden" name="membershipId" value={membershipId} />
        <Button type="submit" variant="outline" size="sm" disabled={pending} aria-label={`${COPY.reset}: ${name}`}>
          {COPY.reset}
        </Button>
      </form>
      <FormErrorAlert error={state.error} />
      {state.issued ? <TemporaryPasswordPanel issued={state.issued} /> : null}
    </div>
  );
}
