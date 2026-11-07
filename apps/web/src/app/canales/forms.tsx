"use client";

import { useActionState } from "react";
import { channelHealthAction, createChannelAction } from "./actions";
import { INITIAL_CHANNEL_STATE } from "./state";
import { INITIAL_STATE } from "@/app/setup/state";
import { ErrorText } from "@/lib/secrets/error-text";

/* Formularios de /canales. El alta envía las tres credenciales de una vez; el valor no vuelve al cliente. */

export function CloudApiForm() {
  const [state, action, pending] = useActionState(createChannelAction, INITIAL_CHANNEL_STATE);
  return (
    <form action={action} aria-label="Alta de canal WhatsApp Cloud API">
      <p style={{ fontSize: 13 }}>
        Las tres credenciales se prueban contra Meta antes de guardarse. Se cifran y no se vuelven a mostrar.
      </p>
      <div>
        <label htmlFor="ch-name">Nombre del canal</label>
        <input id="ch-name" name="displayName" required defaultValue={state.values?.displayName ?? ""} />
        <ErrorText state={state} field="displayName" />
      </div>
      <div>
        <label htmlFor="ch-phone">Identificador de número (phone_number_id)</label>
        <input id="ch-phone" name="phoneNumberId" inputMode="numeric" required defaultValue={state.values?.phoneNumberId ?? ""} />
        <ErrorText state={state} field="phoneNumberId" />
      </div>
      <div>
        <label htmlFor="ch-token">Token de acceso</label>
        <input id="ch-token" name="accessToken" type="password" autoComplete="off" required />
        <ErrorText state={state} field="accessToken" />
      </div>
      <div>
        <label htmlFor="ch-app-secret">App Secret</label>
        <input id="ch-app-secret" name="appSecret" type="password" autoComplete="off" required />
        <ErrorText state={state} field="appSecret" />
      </div>
      <div>
        <label htmlFor="ch-verify">Verify token</label>
        <input id="ch-verify" name="verifyToken" type="password" autoComplete="off" required />
        <ErrorText state={state} field="verifyToken" />
      </div>
      <button type="submit" disabled={pending}>
        Probar y dar de alta
      </button>
      <ErrorText state={state} />
      {state.ok && state.detail ? <p role="status">{state.detail}</p> : null}
    </form>
  );
}

export function HealthButton({ channelId }: { channelId: string }) {
  const [state, action, pending] = useActionState(channelHealthAction, INITIAL_STATE);
  return (
    <form action={action} aria-label="Comprobar salud del canal">
      <input type="hidden" name="channelId" value={channelId} />
      <button type="submit" disabled={pending}>
        Comprobar ahora
      </button>{" "}
      {state.ok ? <span role="status">Canal comprobado: {state.detail}</span> : null}
      <ErrorText state={state} />
    </form>
  );
}
