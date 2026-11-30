"use client";

import { useActionState } from "react";
import { saveAiSettingsAction } from "./actions";
import { INITIAL_AI_FORM_STATE } from "./state";
import { AI_PROFILES, AI_PROVIDERS, type AiSettings } from "./profiles";
import {
  FormItem,
  FormLabel,
  FormControl,
  FormMessage,
} from "@/components/ui/form";
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function AiSettingsForm({ settings }: { settings: AiSettings }) {
  const [state, action, pending] = useActionState(saveAiSettingsAction, INITIAL_AI_FORM_STATE);
  const current = state.saved ?? settings;
  return (
    <form action={action} aria-label="Ajustes de IA" className="space-y-6">
      <FormItem separator={false}>
        <FormLabel htmlFor="ai-provider">Proveedor</FormLabel>
        <FormControl>
          <Select name="provider" defaultValue={current.provider}>
            <SelectTrigger id="ai-provider">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AI_PROVIDERS.map((p) => (
                <SelectItem key={p.value} value={p.value} disabled={!p.available}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormControl>
        {state.fields?.provider ? (
          <FormMessage variant="destructive">{state.fields.provider}</FormMessage>
        ) : null}
      </FormItem>
      <FormItem separator={false}>
        <FormLabel htmlFor="ai-profile">Perfil de modelo</FormLabel>
        <FormControl>
          <Select name="profile" defaultValue={current.profile}>
            <SelectTrigger id="ai-profile">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(AI_PROFILES) as Array<keyof typeof AI_PROFILES>).map((key) => (
                <SelectItem key={key} value={key}>
                  {AI_PROFILES[key].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormControl>
        {state.fields?.profile ? (
          <FormMessage variant="destructive">{state.fields.profile}</FormMessage>
        ) : null}
      </FormItem>
      <FormItem separator={false}>
        <FormLabel htmlFor="ai-budget">Presupuesto diario (USD)</FormLabel>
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
          />
        </FormControl>
        {state.fields?.dailyBudgetUsd ? (
          <FormMessage variant="destructive">{state.fields.dailyBudgetUsd}</FormMessage>
        ) : null}
      </FormItem>
      <Button type="submit" disabled={pending}>
        Guardar ajustes
      </Button>
      {state.ok ? <p role="status">Ajustes guardados.</p> : null}
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}
