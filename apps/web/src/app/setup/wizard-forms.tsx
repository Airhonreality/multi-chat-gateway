"use client";

import { useActionState, useState } from "react";
import { completeSetupAction, createOwnerAction, saveInstanceAction, submitSetupToken } from "./actions";
import { INITIAL_STATE } from "./state";
import { LANGUAGES } from "./constants";
import { ErrorText } from "@/lib/secrets/error-text";

/* Formularios del asistente. Ningún campo de contraseña o secreto se devuelve al cliente tras enviarlo. */


export function TokenForm() {
  const [state, action, pending] = useActionState(submitSetupToken, INITIAL_STATE);
  return (
    <form action={action} aria-label="Token de instalación">
      <label htmlFor="setup-token">Token de instalación (SETUP_TOKEN)</label>{" "}
      <input id="setup-token" name="token" type="password" autoComplete="off" required />{" "}
      <button type="submit" disabled={pending}>
        Continuar
      </button>
      <ErrorText state={state} />
    </form>
  );
}

export function OwnerForm() {
  const [state, action, pending] = useActionState(createOwnerAction, INITIAL_STATE);
  // Nombre y correo se mantienen tras un error (React limpia los formularios al terminar la acción).
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  return (
    <form action={action} aria-label="Propietario de la instancia">
      <p>Crea la cuenta del propietario. Con ella se entra en /acceso y tiene todos los permisos.</p>
      <div>
        <label htmlFor="owner-name">Nombre</label>
        <input id="owner-name" name="name" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />
        <ErrorText state={state} field="name" />
      </div>
      <div>
        <label htmlFor="owner-email">Correo electrónico</label>
        <input id="owner-email" name="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <ErrorText state={state} field="email" />
      </div>
      <div>
        <label htmlFor="owner-password">Contraseña (mínimo 12 caracteres)</label>
        <input id="owner-password" name="password" type="password" autoComplete="new-password" minLength={12} required />
        <ErrorText state={state} field="password" />
      </div>
      <button type="submit" disabled={pending}>
        Crear propietario
      </button>
      <ErrorText state={state} />
    </form>
  );
}

export function InstanceForm() {
  const [state, action, pending] = useActionState(saveInstanceAction, INITIAL_STATE);
  const [timezone, setTimezone] = useState("Europe/Madrid");
  const [instanceName, setInstanceName] = useState("");
  const [agencyName, setAgencyName] = useState("");
  return (
    <form action={action} aria-label="Datos de la instancia">
      <div>
        <label htmlFor="inst-name">Nombre de la instancia</label>
        <input id="inst-name" name="instanceName" required value={instanceName} onChange={(e) => setInstanceName(e.target.value)} />
        <ErrorText state={state} field="instanceName" />
      </div>
      <div>
        <label htmlFor="inst-agency">Nombre de la agencia</label>
        <input id="inst-agency" name="agencyName" required value={agencyName} onChange={(e) => setAgencyName(e.target.value)} />
        <ErrorText state={state} field="agencyName" />
      </div>
      <div>
        <label htmlFor="inst-tz">Zona horaria (IANA, p. ej. Europe/Madrid)</label>
        <input id="inst-tz" name="timezone" required value={timezone} onChange={(e) => setTimezone(e.target.value)} />
        <ErrorText state={state} field="timezone" />
      </div>
      <div>
        <label htmlFor="inst-lang">Idioma</label>
        <select id="inst-lang" name="language" defaultValue="es">
          {LANGUAGES.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
      </div>
      <button type="submit" disabled={pending}>
        Guardar datos
      </button>
      <ErrorText state={state} />
    </form>
  );
}

export function CloseForm() {
  const [state, action, pending] = useActionState(completeSetupAction, INITIAL_STATE);
  if (state.closed) {
    return (
      <section aria-label="Instalación completada" data-state="completed">
        <h2>Instalación completada</h2>
        <p>
          Retira <code>SETUP_TOKEN</code> de Vercel: la aplicación ya no lo usa. Después, <code>/setup</code> responde 404.
        </p>
        <p>Inicia sesión en <a href="/acceso">/acceso</a> para administrar canales e IA.</p>
      </section>
    );
  }
  return (
    <form action={action} aria-label="Cerrar instalación">
      <button type="submit" disabled={pending}>
        Finalizar instalación
      </button>
      <ErrorText state={state} />
    </form>
  );
}
