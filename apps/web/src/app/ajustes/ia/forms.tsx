"use client";

import { useActionState } from "react";
import { ErrorText } from "@/lib/secrets/error-text";
import { saveAiSettingsAction } from "./actions";
import { INITIAL_AI_FORM_STATE } from "./state";
import { AI_PROFILES, AI_PROVIDERS, type AiSettings } from "./profiles";

export function AiSettingsForm({ settings }: { settings: AiSettings }) {
  const [state, action, pending] = useActionState(saveAiSettingsAction, INITIAL_AI_FORM_STATE);
  const current = state.saved ?? settings;
  return (
    <form action={action} aria-label="Ajustes de IA">
      <div>
        <label htmlFor="ai-provider">Proveedor</label>
        <select id="ai-provider" name="provider" defaultValue={current.provider}>
          {AI_PROVIDERS.map((p) => (
            <option key={p.value} value={p.value} disabled={!p.available}>
              {p.label}
            </option>
          ))}
        </select>
        <ErrorText state={state} field="provider" />
      </div>
      <div>
        <label htmlFor="ai-profile">Perfil de modelo</label>
        <select id="ai-profile" name="profile" defaultValue={current.profile}>
          {(Object.keys(AI_PROFILES) as Array<keyof typeof AI_PROFILES>).map((key) => (
            <option key={key} value={key}>
              {AI_PROFILES[key].label}
            </option>
          ))}
        </select>
        <ErrorText state={state} field="profile" />
      </div>
      <div>
        <label htmlFor="ai-budget">Presupuesto diario (USD)</label>
        <input id="ai-budget" name="dailyBudgetUsd" type="number" step="0.5" min="0.5" max="1000" required defaultValue={current.dailyBudgetUsd} />
        <ErrorText state={state} field="dailyBudgetUsd" />
      </div>
      <button type="submit" disabled={pending}>
        Guardar ajustes
      </button>
      {state.ok ? <p role="status">Ajustes guardados.</p> : null}
      <ErrorText state={state} />
    </form>
  );
}
