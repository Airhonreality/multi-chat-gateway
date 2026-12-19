"use client";

import { useActionState, useRef, useState } from "react";
import { saveAiSettingsAction } from "./actions";
import { INITIAL_AI_FORM_STATE } from "./state";
import { AI_PROFILES, AI_PROVIDERS, type AiSettings } from "./profiles";
import { strings } from "@/lib/strings";
import { FormControl, FormField, FormLabel, FormMessage, useFocusFirstInvalid } from "@/components/ui/form";
import { Select, SelectTrigger, SelectContent, SelectGroup, SelectItem, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

const COPY = strings.aiSettings;

export function AiSettingsForm({ settings }: { settings: AiSettings }) {
  const [state, action, pending] = useActionState(saveAiSettingsAction, INITIAL_AI_FORM_STATE);
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirstInvalid(formRef, state.fields);
  const current = state.saved ?? settings;
  // Los selects viajan en inputs ocultos sincronizados con el estado: el <select> nativo de Radix no es
  // fiable dentro de este formulario (React reinicia los campos tras cada acción).
  const [provider, setProvider] = useState<string>(current.provider);
  const [profile, setProfile] = useState<string>(current.profile);
  return (
    <form ref={formRef} action={action} aria-label={COPY.formLabel} className="space-y-6">
      <FormField>
        <FormLabel htmlFor="ai-provider">{COPY.provider}</FormLabel>
        <FormControl>
          <input type="hidden" name="provider" value={provider} />
          <Select value={provider} onValueChange={setProvider}>
            <SelectTrigger id="ai-provider" aria-invalid={state.fields?.provider ? true : undefined}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {AI_PROVIDERS.map((p) => (
                  <SelectItem key={p.value} value={p.value} disabled={!p.available}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </FormControl>
        {state.fields?.provider ? (
          <FormMessage id="provider-error" variant="destructive">{state.fields.provider}</FormMessage>
        ) : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="ai-profile">{COPY.profile}</FormLabel>
        <FormControl>
          <input type="hidden" name="profile" value={profile} />
          <Select value={profile} onValueChange={setProfile}>
            <SelectTrigger id="ai-profile" aria-invalid={state.fields?.profile ? true : undefined}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {(Object.keys(AI_PROFILES) as Array<keyof typeof AI_PROFILES>).map((key) => (
                  <SelectItem key={key} value={key}>
                    {AI_PROFILES[key].label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </FormControl>
        {state.fields?.profile ? (
          <FormMessage id="profile-error" variant="destructive">{state.fields.profile}</FormMessage>
        ) : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="ai-budget">{COPY.budget}</FormLabel>
        <FormControl>
          <Input
            id="ai-budget"
            name="dailyBudgetUsd"
            type="number"
            step="0.5"
            min="0.5"
            max="1000"
            required
            defaultValue={current.dailyBudgetUsd}
            aria-invalid={state.fields?.dailyBudgetUsd ? true : undefined}
            aria-describedby={state.fields?.dailyBudgetUsd ? "ai-budget-help ai-budget-error" : "ai-budget-help"}
          />
        </FormControl>
        <FormMessage id="ai-budget-help">{COPY.budgetHelp}</FormMessage>
        {state.fields?.dailyBudgetUsd ? (
          <FormMessage id="ai-budget-error" variant="destructive">{state.fields.dailyBudgetUsd}</FormMessage>
        ) : null}
      </FormField>
      <Button type="submit" disabled={pending}>
        {COPY.save}
      </Button>
      {state.ok ? <p role="status">{COPY.saved}</p> : null}
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}
