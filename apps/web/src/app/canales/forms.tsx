"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createChannelAction, createBaileysGatewayAction } from "./actions";
import { INITIAL_CHANNEL_STATE } from "./state";
import { INITIAL_BAILEYS_STATE } from "./state";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormControl, FormField, FormLabel, FormMessage, useFocusFirstInvalid } from "@/components/ui/form";

/*
 * Formularios de /canales. Los valores de credenciales nunca vuelven al cliente.
 * Cada campo: etiqueta visible, ayuda bajo el campo (`-help`), error junto al campo (`-error`) con
 * `aria-invalid` y `aria-describedby`. Tras un error el foco va al primer campo inválido.
 */

const CLOUD = strings.canales.cloudApi;
const BAILEYS = strings.canales.baileys;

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

/**
 * Paso 1 del asistente: crea el gateway y su canal. Al terminar entrega el comando de emparejamiento
 * (con el token ya incluido) al asistente, que lo muestra con botón de copiar. Sin secretos en pantalla.
 * `onIssued` debe ser estable (un setState): se usa en un efecto.
 */
export function BaileysGatewayForm({ onIssued }: { onIssued: (issued: { command: string; expiresAt: string }) => void }) {
  const [state, action, pending] = useActionState(createBaileysGatewayAction, INITIAL_BAILEYS_STATE);
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirstInvalid(formRef, state.fields);
  useEffect(() => {
    if (state.ok && state.command && state.expiresAt) onIssued({ command: state.command, expiresAt: state.expiresAt });
  }, [state, onIssued]);
  return (
    <form ref={formRef} action={action} aria-label={BAILEYS.gatewayFormLabel} className="space-y-4">
      <p className="text-sm">{BAILEYS.gatewayFormIntro}</p>
      <FormField>
        <FormLabel htmlFor="bg-name">{BAILEYS.gatewayName}</FormLabel>
        <FormControl>
          <Input
            id="bg-name"
            name="displayName"
            required
            defaultValue={state.values?.displayName ?? ""}
            placeholder={BAILEYS.gatewayNamePlaceholder}
            {...fieldA11y(state.fields, "displayName")}
          />
        </FormControl>
        <FormMessage id="displayName-help">{BAILEYS.gatewayNameHelp}</FormMessage>
        {state.fields?.displayName ? <FormMessage id="displayName-error" variant="destructive">{state.fields.displayName}</FormMessage> : null}
      </FormField>
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? BAILEYS.creating : BAILEYS.createGateway}
      </Button>
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}

export function BaileysHealthButton({ channelId }: { channelId: string }) {
  const [result, setResult] = useState<{ status: string; detail?: string } | null>(null);
  const [checking, setChecking] = useState<boolean>(false);

  async function check() {
    setChecking(true);
    try {
      const res = await fetch(`/api/gateway/health`, { cache: "no-store", credentials: "include" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResult({ status: "error", detail: json.error ?? `HTTP ${res.status}` });
        return;
      }
      setResult({
        status: json.status ?? "unknown",
        detail: json.lastHeartbeatAt
          ? BAILEYS.health.heartbeatAge.replace("{seconds}", String(json.heartbeatAgeSeconds ?? 0))
          : BAILEYS.health.noHeartbeat,
      });
    } catch {
      setResult({ status: "error", detail: BAILEYS.health.endpointError });
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="flex gap-2 items-center mt-4">
      <Button onClick={check} disabled={checking}>
        {checking ? BAILEYS.qr.scanning : BAILEYS.health.check}
      </Button>
      {result && (
        <span role="status" className="text-sm">
          {BAILEYS.health.status}: {result.status === "error" ? strings.status.error : (BAILEYS.status[result.status as keyof typeof BAILEYS.status] ?? BAILEYS.status.unknown)}
          {result.detail ? ` · ${result.detail}` : ""}
        </span>
      )}
    </div>
  );
}
