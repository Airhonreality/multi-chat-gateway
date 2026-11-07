"use server";

import { revalidatePath } from "next/cache";
import { adminGate, gateError } from "@/lib/secrets/admin";
import type { ActionState } from "@/app/setup/state";
import { saveAiSettings, storeAiKey, type AiDeps } from "./service";
import type { AiSaveResult } from "./service";
import type { AiFormState } from "./state";

/* Acciones de /ajustes/ia. Cada una vuelve a comprobar `admin:manage`. Sin valores de claves en la respuesta. */


export async function saveAiSettingsAction(_prev: AiFormState, formData: FormData): Promise<AiFormState> {
  const gate = await adminGate();
  if (gate.kind !== "ok") return { ok: false, error: gateError(gate) };
  const deps: AiDeps = { instance: gate.container.instance, secrets: gate.secrets, probes: gate.probes };
  const result: AiSaveResult = await saveAiSettings(
    deps,
    { membershipId: gate.session.membershipId, organizationId: gate.session.organizationId },
    {
      provider: formData.get("provider"),
      profile: formData.get("profile"),
      dailyBudgetUsd: formData.get("dailyBudgetUsd"),
    },
  );
  revalidatePath("/ajustes/ia");
  if (!result.ok) return { ok: false, error: result.error, ...(result.fields ? { fields: result.fields } : {}) };
  return { ok: true, saved: result.value };
}

export async function aiKeyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const gate = await adminGate();
  if (gate.kind !== "ok") return { ok: false, error: gateError(gate) };
  const deps: AiDeps = { instance: gate.container.instance, secrets: gate.secrets, probes: gate.probes };
  const intent = formData.get("intent") === "save" ? "save" : "probe";
  const result = await storeAiKey(
    deps,
    { membershipId: gate.session.membershipId, organizationId: gate.session.organizationId },
    { value: String(formData.get("value") ?? ""), intent },
  );
  revalidatePath("/ajustes/ia");
  if (!result.ok) return { ok: false, error: result.reason };
  return {
    ok: true,
    detail: result.detail,
    ...(result.fingerprint ? { fingerprint: result.fingerprint } : {}),
    ...(result.replaced !== undefined ? { replaced: result.replaced } : {}),
  };
}
