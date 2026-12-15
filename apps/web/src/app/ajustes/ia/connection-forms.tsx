"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { deleteAiConnectionAction, probeAiConnectionAction, saveAiConnectionAction } from "./actions";
import {
  INITIAL_CONNECTION_ACTION_STATE,
  INITIAL_CONNECTION_FORM_STATE,
} from "./state";
import { AI_PRESETS, AI_PRESET_IDS, type AiConnection, type AiPresetId } from "./profiles";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FormLabel } from "@/components/ui/form";

/*
 * Conexiones de proveedor de IA (docs/decisions/e14-agentes-mcp.md, sección 1). La clave se escribe
 * aquí, se prueba y se guarda cifrada; el valor no vuelve al cliente tras la respuesta. Los errores
 * llevan role="alert" y el foco va al campo con problema.
 */

const COPY = {
  newTitle: "Añadir conexión",
  name: "Nombre de la conexión",
  preset: "Proveedor",
  baseUrl: "URL base",
  baseUrlHelp: "Solo para proveedores personalizados. Debe empezar por https:// (o http:// en localhost).",
  apiKey: "Clave de API",
  apiKeyHelp: "Se cifra al guardar. No se vuelve a mostrar.",
  testModel: "Modelo de prueba (opcional)",
  testModelHelp: "Si lo dejas vacío, la prueba usa el primer modelo de la lista del proveedor.",
  probe: "Probar conexión",
  save: "Guardar conexión",
  working: "Comprobando con el proveedor…",
  saved: "Conexión guardada",
  removeLabel: "Eliminar",
  removing: "Eliminando…",
  probeRow: "Probar",
  probing: "Probando…",
  fingerprint: "huella",
  noFingerprint: "sin clave",
  connectionsTitle: "Conexiones guardadas",
  none: "Todavía no hay conexiones. Añade una para usar un modelo real.",
} as const;

export interface PresetOption {
  id: AiPresetId;
  label: string;
  baseUrl: string | null;
}

export const PRESET_OPTIONS: PresetOption[] = AI_PRESET_IDS.map((id) => ({
  id,
  label: AI_PRESETS[id].label,
  baseUrl: AI_PRESETS[id].baseUrl,
}));

export function NewConnectionForm() {
  const [state, action, pending] = useActionState(saveAiConnectionAction, INITIAL_CONNECTION_FORM_STATE);
  const [preset, setPreset] = useState<AiPresetId>("openrouter");
  const [apiKey, setApiKey] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const custom = preset === "personalizado";

  // Tras guardar, la clave sale del formulario: no debe quedar en el DOM ni en el estado.
  useEffect(() => {
    if (state.ok && state.connectionId) setApiKey("");
  }, [state]);
  // Foco al primer campo con error (o al bloque de error si no es de un campo concreto).
  useEffect(() => {
    if (state.ok) return;
    const firstField = state.fields ? Object.keys(state.fields)[0] : undefined;
    const target = firstField ? formRef.current?.querySelector<HTMLElement>(`[name="${firstField}"]`) : errorRef.current;
    target?.focus();
  }, [state]);

  const fieldError = (key: string) => state.fields?.[key];
  return (
    <form ref={formRef} action={action} aria-labelledby="h-nueva-conexion" className="mt-4 space-y-4" noValidate>
      <h3 id="h-nueva-conexion" className="font-semibold">{COPY.newTitle}</h3>

      <div>
        <FormLabel htmlFor="conn-name">{COPY.name}</FormLabel>
        <Input
          id="conn-name"
          name="name"
          required
          maxLength={60}
          autoComplete="off"
          className="mt-1 max-w-md"
          aria-invalid={fieldError("name") ? true : undefined}
          aria-describedby={fieldError("name") ? "conn-name-error" : undefined}
        />
        {fieldError("name") ? <p id="conn-name-error" className="text-sm text-destructive">{fieldError("name")}</p> : null}
      </div>

      <div>
        <FormLabel htmlFor="conn-preset">{COPY.preset}</FormLabel>
        <select
          id="conn-preset"
          name="preset"
          value={preset}
          onChange={(e) => setPreset(e.target.value as AiPresetId)}
          className="mt-1 block max-w-md rounded-md border bg-background px-3 py-2 text-sm"
          aria-invalid={fieldError("preset") ? true : undefined}
        >
          {PRESET_OPTIONS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>

      {custom ? (
        <div>
          <FormLabel htmlFor="conn-base-url">{COPY.baseUrl}</FormLabel>
          <Input
            id="conn-base-url"
            name="baseUrl"
            type="url"
            required
            placeholder="https://proveedor.ejemplo/v1"
            className="mt-1 max-w-md"
            aria-describedby={fieldError("baseUrl") ? "conn-base-url-help conn-base-url-error" : "conn-base-url-help"}
            aria-invalid={fieldError("baseUrl") ? true : undefined}
          />
          <p id="conn-base-url-help" className="text-sm text-muted-foreground">{COPY.baseUrlHelp}</p>
          {fieldError("baseUrl") ? <p id="conn-base-url-error" className="text-sm text-destructive">{fieldError("baseUrl")}</p> : null}
        </div>
      ) : (
        <input type="hidden" name="baseUrl" value="" />
      )}

      <div>
        <FormLabel htmlFor="conn-api-key">{COPY.apiKey}</FormLabel>
        <Input
          id="conn-api-key"
          name="apiKey"
          type="password"
          autoComplete="off"
          required
          maxLength={512}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          className="mt-1 max-w-md"
          aria-invalid={fieldError("apiKey") ? true : undefined}
          aria-describedby={fieldError("apiKey") ? "conn-api-key-help conn-api-key-error" : "conn-api-key-help"}
        />
        <p id="conn-api-key-help" className="text-sm text-muted-foreground">{COPY.apiKeyHelp}</p>
        {fieldError("apiKey") ? <p id="conn-api-key-error" className="text-sm text-destructive">{fieldError("apiKey")}</p> : null}
      </div>

      <div>
        <FormLabel htmlFor="conn-test-model">{COPY.testModel}</FormLabel>
        <Input
          id="conn-test-model"
          name="testModel"
          autoComplete="off"
          maxLength={200}
          className="mt-1 max-w-md"
          aria-describedby="conn-test-model-help"
        />
        <p id="conn-test-model-help" className="text-sm text-muted-foreground">{COPY.testModelHelp}</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="intent" value="probe" variant="outline" disabled={pending || apiKey.length === 0} aria-busy={pending || undefined}>
          {COPY.probe}
        </Button>
        <Button type="submit" name="intent" value="save" disabled={pending || apiKey.length === 0} aria-busy={pending || undefined}>
          {COPY.save}
        </Button>
      </div>
      {pending ? <p role="status" className="text-sm">{COPY.working}</p> : null}
      {state.ok && state.detail ? (
        <p role="status" className="text-sm">
          {state.detail}
          {state.fingerprint ? ` Huella: ${state.fingerprint}.` : ""}
        </p>
      ) : null}
      {!state.ok && state.error ? (
        <p ref={errorRef} tabIndex={-1} role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}

export function ConnectionList({ connections, fingerprints }: { connections: AiConnection[]; fingerprints: Record<string, string | null> }) {
  if (connections.length === 0) return <p className="text-sm text-muted-foreground">{COPY.none}</p>;
  return (
    <div>
      <h3 className="font-semibold">{COPY.connectionsTitle}</h3>
      <ul className="mt-2 divide-y rounded-md border">
        {connections.map((c) => (
          <ConnectionRow key={c.id} connection={c} fingerprint={fingerprints[c.id] ?? null} />
        ))}
      </ul>
    </div>
  );
}

function ConnectionRow({ connection, fingerprint }: { connection: AiConnection; fingerprint: string | null }) {
  const [probe, probeAction, probing] = useActionState(probeAiConnectionAction, INITIAL_CONNECTION_ACTION_STATE);
  const [removed, removeAction, removing] = useActionState(deleteAiConnectionAction, INITIAL_CONNECTION_ACTION_STATE);
  const label = AI_PRESETS[connection.preset].label;
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 p-3">
      <div>
        <p className="font-medium">{connection.name}</p>
        <p className="text-sm text-muted-foreground">
          {label} · {connection.baseUrl} · {fingerprint ? `${COPY.fingerprint} ${fingerprint}` : COPY.noFingerprint}
        </p>
        {probe.ok && probe.detail ? <p role="status" className="text-sm">{probe.detail}</p> : null}
        {!probe.ok && probe.error ? <p role="alert" className="text-sm text-destructive">{probe.error}</p> : null}
        {!removed.ok && removed.error ? <p role="alert" className="text-sm text-destructive">{removed.error}</p> : null}
      </div>
      <div className="flex gap-2">
        <form action={probeAction}>
          <input type="hidden" name="connectionId" value={connection.id} />
          <Button type="submit" variant="outline" disabled={probing || removing} aria-busy={probing || undefined}>
            {probing ? COPY.probing : `${COPY.probeRow} ${connection.name}`}
          </Button>
        </form>
        <form action={removeAction}>
          <input type="hidden" name="connectionId" value={connection.id} />
          <Button type="submit" variant="destructive" disabled={probing || removing} aria-busy={removing || undefined}>
            {removing ? COPY.removing : `${COPY.removeLabel} ${connection.name}`}
          </Button>
        </form>
      </div>
    </li>
  );
}
