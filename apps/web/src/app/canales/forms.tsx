"use client";

import { useActionState, useRef } from "react";
import { createChannelAction } from "./actions";
import { INITIAL_CHANNEL_STATE } from "./state";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormControl, FormField, FormLabel, FormMessage, useFocusFirstInvalid } from "@/components/ui/form";

/*
 * Formulario de alta de WhatsApp Cloud API (fuera de la pantalla principal). Las credenciales nunca vuelven al cliente.
 * Cada campo: etiqueta visible, ayuda bajo el campo (`-help`), error junto al campo (`-error`) con
 * `aria-invalid` y `aria-describedby`. Tras un error el foco va al primer campo inválido.
 */

const CLOUD = strings.canales.cloudApi;

/** Estado de error de un campo: marca el control y enlaza el mensaje con `aria-describedby`. */
function fieldA11y(fields: Record<string, string> | undefined, name: string) {
  const error = fields?.[name];
  return {
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": error ? `${name}-help ${name}-error` : `${name}-help`,
  };
}

export function CloudApiForm() {
  const [state, action, pending] = useActionState(createChannelAction, INITIAL_CHANNEL_STATE);
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirstInvalid(formRef, state.fields);
  return (
    <form ref={formRef} action={action} aria-label={CLOUD.formLabel} className="space-y-4">
      <p className="text-sm">{CLOUD.intro}</p>
      <FormField>
        <FormLabel htmlFor="ch-name">{CLOUD.displayName}</FormLabel>
        <FormControl>
          <Input id="ch-name" name="displayName" required defaultValue={state.values?.displayName ?? ""} {...fieldA11y(state.fields, "displayName")} />
        </FormControl>
        <FormMessage id="ch-name-help">{CLOUD.displayNameHelp}</FormMessage>
        {state.fields?.displayName ? <FormMessage id="displayName-error" variant="destructive">{state.fields.displayName}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="ch-phone">{CLOUD.phoneNumberId}</FormLabel>
        <FormControl>
          <Input id="ch-phone" name="phoneNumberId" inputMode="numeric" required defaultValue={state.values?.phoneNumberId ?? ""} {...fieldA11y(state.fields, "phoneNumberId")} />
        </FormControl>
        <FormMessage id="phoneNumberId-help">{CLOUD.phoneNumberIdHelp}</FormMessage>
        {state.fields?.phoneNumberId ? <FormMessage id="phoneNumberId-error" variant="destructive">{state.fields.phoneNumberId}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="ch-token">{CLOUD.accessToken}</FormLabel>
        <FormControl>
          <Input id="ch-token" name="accessToken" type="password" autoComplete="off" required {...fieldA11y(state.fields, "accessToken")} />
        </FormControl>
        <FormMessage id="accessToken-help">{CLOUD.accessTokenHelp}</FormMessage>
        {state.fields?.accessToken ? <FormMessage id="accessToken-error" variant="destructive">{state.fields.accessToken}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="ch-app-secret">{CLOUD.appSecret}</FormLabel>
        <FormControl>
          <Input id="ch-app-secret" name="appSecret" type="password" autoComplete="off" required {...fieldA11y(state.fields, "appSecret")} />
        </FormControl>
        <FormMessage id="appSecret-help">{CLOUD.appSecretHelp}</FormMessage>
        {state.fields?.appSecret ? <FormMessage id="appSecret-error" variant="destructive">{state.fields.appSecret}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="ch-verify">{CLOUD.verifyToken}</FormLabel>
        <FormControl>
          <Input id="ch-verify" name="verifyToken" type="password" autoComplete="off" required {...fieldA11y(state.fields, "verifyToken")} />
        </FormControl>
        <FormMessage id="verifyToken-help">{CLOUD.verifyTokenHelp}</FormMessage>
        {state.fields?.verifyToken ? <FormMessage id="verifyToken-error" variant="destructive">{state.fields.verifyToken}</FormMessage> : null}
      </FormField>
      <Button type="submit" disabled={pending} className="w-full">
        {CLOUD.submit}
      </Button>
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
      {state.ok && state.detail ? <p role="status" className="text-sm">{state.detail}</p> : null}
    </form>
  );
}
