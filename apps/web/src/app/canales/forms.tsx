"use client";

import { useActionState, useState } from "react";
import { createChannelAction, createBaileysGatewayAction } from "./actions";
import { INITIAL_CHANNEL_STATE } from "./state";
import { INITIAL_BAILEYS_STATE } from "./state";
import { ErrorText } from "@/lib/secrets/error-text";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormControl, FormField, FormLabel, FormMessage } from "@/components/ui/form";

/* Formularios de /canales. Los valores de credenciales nunca vuelven al cliente. */

export function CloudApiForm() {
  const [state, action, pending] = useActionState(createChannelAction, INITIAL_CHANNEL_STATE);
  return (
    <form action={action} aria-label="Alta de canal WhatsApp Cloud API" className="space-y-4">
      <p className="text-sm">
        Las tres credenciales se prueban contra Meta antes de guardarse. Se cifran y no se vuelven a mostrar.
      </p>
      <FormField>
        <FormLabel htmlFor="ch-name">Nombre del canal</FormLabel>
        <FormControl>
          <Input id="ch-name" name="displayName" required defaultValue={state.values?.displayName ?? ""} />
        </FormControl>
        <FormMessage>
          <ErrorText state={state} field="displayName" />
        </FormMessage>
      </FormField>
      <FormField>
        <FormLabel htmlFor="ch-phone">Identificador de número (phone_number_id)</FormLabel>
        <FormControl>
          <Input id="ch-phone" name="phoneNumberId" inputMode="numeric" required defaultValue={state.values?.phoneNumberId ?? ""} />
        </FormControl>
        <FormMessage>
          <ErrorText state={state} field="phoneNumberId" />
        </FormMessage>
      </FormField>
      <FormField>
        <FormLabel htmlFor="ch-token">Token de acceso</FormLabel>
        <FormControl>
          <Input id="ch-token" name="accessToken" type="password" autoComplete="off" required />
        </FormControl>
        <FormMessage>
          <ErrorText state={state} field="accessToken" />
        </FormMessage>
      </FormField>
      <FormField>
        <FormLabel htmlFor="ch-app-secret">App Secret</FormLabel>
        <FormControl>
          <Input id="ch-app-secret" name="appSecret" type="password" autoComplete="off" required />
        </FormControl>
        <FormMessage>
          <ErrorText state={state} field="appSecret" />
        </FormMessage>
      </FormField>
      <FormField>
        <FormLabel htmlFor="ch-verify">Verify token</FormLabel>
        <FormControl>
          <Input id="ch-verify" name="verifyToken" type="password" autoComplete="off" required />
        </FormControl>
        <FormMessage>
          <ErrorText state={state} field="verifyToken" />
        </FormMessage>
      </FormField>
      <Button type="submit" disabled={pending} className="w-full">
        Probar y dar de alta
      </Button>
      <FormMessage>
        <ErrorText state={state} />
      </FormMessage>
      {state.ok && state.detail ? <p role="status" className="text-sm">{state.detail}</p> : null}
    </form>
  );
}

/** Alta de un gateway Baileys local (máquina propia): solo nombre del gateway. */
export function BaileysGatewayForm() {
  const [state, action, pending] = useActionState(createBaileysGatewayAction, INITIAL_BAILEYS_STATE);
  return (
    <form action={action} aria-label="Alta de gateway Baileys local" className="space-y-4">
      <p className="text-sm">
        Se genera un id de gateway y un secreto compartido de alta entropía, guardado cifrado. Solo se muestra la huella para verificar la configuración del gateway local.
      </p>
      <FormField>
        <FormLabel htmlFor="bg-name">{strings.canales.baileys.gatewayName}</FormLabel>
        <FormControl>
          <Input id="bg-name" name="displayName" required defaultValue={state.values?.displayName ?? ""} placeholder={strings.canales.baileys.gatewayNamePlaceholder} />
        </FormControl>
        <FormMessage>
          <ErrorText state={state} field="displayName" />
        </FormMessage>
      </FormField>
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? strings.canales.baileys.creating : strings.canales.baileys.createGateway}
      </Button>
      <FormMessage>
        <ErrorText state={state} />
      </FormMessage>
      {state.ok && (
        <div className="border-t border-border pt-2 mt-4 space-y-2">
          <p role="status" className="text-sm">{state.detail}</p>
          {state.fingerprint && (
            <p className="text-sm">
              Huella del secreto compartido: <span className="font-mono">{state.fingerprint}</span>{" "}
              (clave v{state.keyVersion ?? "?"}).
            </p>
          )}
          {state.sharedSecret && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
              <p className="text-xs text-amber-800 font-semibold mb-2">
                ⚠️ Copia este secreto ahora. No se volverá a mostrar. Necesitas ponerlo en GATEWAY_SHARED_SECRET del gateway Baileys local.
              </p>
              <div className="flex gap-2">
                <pre className="flex-1 text-xs font-mono bg-amber-100 p-2 rounded break-all">{state.sharedSecret}</pre>
                <Button size="sm" onClick={() => { if (typeof window !== "undefined") void window.navigator.clipboard.writeText(state.sharedSecret ?? "") }}>
                  Copiar
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </form>
  );
}

const BAILEYS_STATUS_LABEL: Record<string, string> = {
  online: strings.canales.baileys.status.online,
  degraded: strings.canales.baileys.status.degraded,
  offline: strings.canales.baileys.status.offline,
  never_connected: strings.canales.baileys.status.never_connected,
};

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
        status: json.status ?? "desconocido",
        detail: json.lastHeartbeatAt ? `Último latido hace ${json.heartbeatAgeSeconds ?? 0}s` : "Sin latido registrado",
      });
    } catch {
      setResult({ status: "error", detail: "No se pudo contactar con el endpoint de salud." });
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="flex gap-2 items-center mt-4">
      <Button onClick={check} disabled={checking}>
        {checking ? strings.canales.baileys.qr.scanning : "Comprobar salud"}
      </Button>
      {result && (
        <span role="status" className="text-sm">
          Estado: {BAILEYS_STATUS_LABEL[result.status] ?? result.status}{result.detail ? ` · ${result.detail}` : ""}
        </span>
      )}
    </div>
  );
}
