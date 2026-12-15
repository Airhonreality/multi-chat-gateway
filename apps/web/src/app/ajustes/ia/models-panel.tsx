"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import { loadAiModelsAction, saveAiSettingsAction } from "./actions";
import {
  INITIAL_AI_SETTINGS_FORM_STATE,
  INITIAL_MODELS_LIST_STATE,
} from "./state";
import { AI_PRESETS, AI_ROLES, AI_ROLE_LABELS, type AiConnection, type AiModels, type AiRole, type AiSettings } from "./profiles";
import { filterModels, formatContext, formatUsdPerMillion } from "./models-filter";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FormLabel } from "@/components/ui/form";

/*
 * Elección de modelos y presupuesto. Los modelos no están fijados en el código: se piden al proveedor
 * de la conexión elegida y el operador asigna uno por etapa. La tabla es navegable con teclado y tiene
 * encabezados asociados; el filtro y la búsqueda son controles con etiqueta.
 */

const COPY = {
  title: "Modelos y presupuesto",
  listTitle: "Lista de modelos",
  connection: "Conexión",
  load: "Cargar modelos",
  loading: "Cargando modelos del proveedor…",
  search: "Buscar modelo",
  searchHelp: "Busca por identificador o nombre.",
  onlyTools: "Solo modelos que soportan herramientas",
  count: "Mostrando {shown} de {total} modelos.",
  noMatch: "Ningún modelo coincide con la búsqueda.",
  notLoaded: "Carga los modelos de la conexión para ver la lista y elegir uno por etapa.",
  caption: "Modelos de {name}",
  colModel: "Modelo",
  colContext: "Contexto",
  colInput: "Entrada (USD por millón)",
  colOutput: "Salida (USD por millón)",
  colTools: "Herramientas",
  yes: "Sí",
  no: "No",
  unset: "Sin elegir",
  notInList: "(actual, no está en la lista cargada)",
  roleLabel: "Modelo para {role}",
  budget: "Presupuesto diario (USD)",
  budgetHelp: "Entre 0,5 y 1000 USD al día.",
  save: "Guardar ajustes",
  saved: "Ajustes guardados.",
  noConnections: "Añade primero una conexión de proveedor.",
} as const;

export function ModelsPanel({ connections, settings }: { connections: AiConnection[]; settings: AiSettings }) {
  const [connectionId, setConnectionId] = useState(settings.connectionId ?? connections[0]?.id ?? "");
  const [models, setModels] = useState<AiModels>(settings.models);
  const [query, setQuery] = useState("");
  const [onlyTools, setOnlyTools] = useState(false);
  const [loadState, loadAction, loading] = useActionState(loadAiModelsAction, INITIAL_MODELS_LIST_STATE);
  const [saveState, saveAction, saving] = useActionState(saveAiSettingsAction, INITIAL_AI_SETTINGS_FORM_STATE);

  // Tras guardar, el estado local pasa a ser lo guardado.
  useEffect(() => {
    if (saveState.ok && saveState.saved) setModels(saveState.saved.models);
  }, [saveState]);

  // Solo se muestra la lista si corresponde a la conexión seleccionada ahora.
  const loaded = loadState.ok && loadState.connectionId === connectionId ? loadState : null;
  const allModels = useMemo(() => loaded?.models ?? [], [loaded]);
  const shown = useMemo(() => filterModels(allModels, { query, onlyWithTools: onlyTools }), [allModels, query, onlyTools]);

  if (connections.length === 0) {
    return <p className="text-sm text-muted-foreground">{COPY.noConnections}</p>;
  }

  return (
    <div className="space-y-6">
      <form action={loadAction} className="flex flex-wrap items-end gap-3" aria-label={COPY.load}>
        <div>
          <FormLabel htmlFor="models-connection">{COPY.connection}</FormLabel>
          <select
            id="models-connection"
            value={connectionId}
            onChange={(e) => setConnectionId(e.target.value)}
            className="mt-1 block min-w-64 rounded-md border bg-background px-3 py-2 text-sm"
          >
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({AI_PRESETS[c.preset].label})
              </option>
            ))}
          </select>
        </div>
        <input type="hidden" name="connectionId" value={connectionId} />
        <Button type="submit" variant="outline" disabled={loading || connectionId === ""} aria-busy={loading || undefined}>
          {COPY.load}
        </Button>
      </form>

      {loading ? <p role="status" className="text-sm">{COPY.loading}</p> : null}
      {!loading && !loadState.ok && loadState.error ? (
        <p role="alert" className="text-sm text-destructive">{loadState.error}</p>
      ) : null}

      {loaded && loaded.models ? (
        <section aria-labelledby="h-lista-modelos" className="space-y-3">
          <h3 id="h-lista-modelos" className="font-semibold">{COPY.listTitle}</h3>
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <FormLabel htmlFor="models-search">{COPY.search}</FormLabel>
              <Input
                id="models-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="mt-1 w-72"
                aria-describedby="models-search-help"
                autoComplete="off"
              />
              <p id="models-search-help" className="text-sm text-muted-foreground">{COPY.searchHelp}</p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={onlyTools} onChange={(e) => setOnlyTools(e.target.checked)} />
              {COPY.onlyTools}
            </label>
          </div>
          <p role="status" className="text-sm">
            {COPY.count.replace("{shown}", String(shown.length)).replace("{total}", String(allModels.length))}
          </p>
          <div className="max-h-96 overflow-auto rounded-md border">
            <table className="w-full text-sm">
              <caption className="sr-only">{COPY.caption.replace("{name}", loaded.connectionName ?? "")}</caption>
              <thead className="sticky top-0 bg-background">
                <tr>
                  <th scope="col" className="p-2 text-left">{COPY.colModel}</th>
                  <th scope="col" className="p-2 text-right">{COPY.colContext}</th>
                  <th scope="col" className="p-2 text-right">{COPY.colInput}</th>
                  <th scope="col" className="p-2 text-right">{COPY.colOutput}</th>
                  <th scope="col" className="p-2 text-left">{COPY.colTools}</th>
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-2 text-muted-foreground">{COPY.noMatch}</td>
                  </tr>
                ) : (
                  shown.map((m) => (
                    <tr key={m.id} className="border-t">
                      <th scope="row" className="p-2 text-left font-normal">
                        <span className="block font-medium">{m.name}</span>
                        <span className="block text-xs text-muted-foreground">{m.id}</span>
                      </th>
                      <td className="p-2 text-right">{formatContext(m.contextLength)}</td>
                      <td className="p-2 text-right">{formatUsdPerMillion(m.inputUsdPerMTok)}</td>
                      <td className="p-2 text-right">{formatUsdPerMillion(m.outputUsdPerMTok)}</td>
                      <td className="p-2">{m.supportsTools ? COPY.yes : COPY.no}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">{COPY.notLoaded}</p>
      )}

      <form action={saveAction} aria-label={COPY.title} className="space-y-4">
        <input type="hidden" name="connectionId" value={connectionId} />
        {AI_ROLES.map((role) => (
          <RoleSelect
            key={role}
            role={role}
            value={models[role]}
            options={allModels.map((m) => ({ id: m.id, label: m.name }))}
            error={saveState.fields?.[role]}
            onChange={(next) => setModels((prev) => ({ ...prev, [role]: next }))}
          />
        ))}
        <div>
          <FormLabel htmlFor="ai-budget">{COPY.budget}</FormLabel>
          <Input
            id="ai-budget"
            name="dailyBudgetUsd"
            type="number"
            step="0.5"
            min="0.5"
            max="1000"
            required
            defaultValue={settings.dailyBudgetUsd}
            className="mt-1 max-w-xs"
            aria-invalid={saveState.fields?.dailyBudgetUsd ? true : undefined}
            aria-describedby={saveState.fields?.dailyBudgetUsd ? "ai-budget-help ai-budget-error" : "ai-budget-help"}
          />
          <p id="ai-budget-help" className="text-sm text-muted-foreground">{COPY.budgetHelp}</p>
          {saveState.fields?.dailyBudgetUsd ? (
            <p id="ai-budget-error" className="text-sm text-destructive">{saveState.fields.dailyBudgetUsd}</p>
          ) : null}
        </div>
        <Button type="submit" disabled={saving} aria-busy={saving || undefined}>
          {COPY.save}
        </Button>
        {saveState.ok ? <p role="status" className="text-sm">{COPY.saved}</p> : null}
        {!saveState.ok && saveState.error ? <p role="alert" className="text-sm text-destructive">{saveState.error}</p> : null}
        {saveState.fields?.connectionId ? <p role="alert" className="text-sm text-destructive">{saveState.fields.connectionId}</p> : null}
      </form>
    </div>
  );
}

function RoleSelect({
  role,
  value,
  options,
  error,
  onChange,
}: {
  role: AiRole;
  value: string | null;
  options: Array<{ id: string; label: string }>;
  error: string | undefined;
  onChange: (next: string | null) => void;
}) {
  const id = `ai-model-${role}`;
  const inList = value === null || options.some((o) => o.id === value);
  return (
    <div>
      <FormLabel htmlFor={id}>{COPY.roleLabel.replace("{role}", AI_ROLE_LABELS[role])}</FormLabel>
      <select
        id={id}
        name={role}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
        className="mt-1 block min-w-72 rounded-md border bg-background px-3 py-2 text-sm"
        aria-invalid={error ? true : undefined}
        aria-describedby={options.length === 0 ? `${id}-help` : undefined}
      >
        <option value="">{COPY.unset}</option>
        {value !== null && !inList ? <option value={value}>{`${value} ${COPY.notInList}`}</option> : null}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      {options.length === 0 ? <p id={`${id}-help`} className="text-sm text-muted-foreground">{COPY.notLoaded}</p> : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
