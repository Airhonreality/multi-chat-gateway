import { z } from "zod";
import type { InstanceRepository } from "@agency/db";
import type { SecretsAdminPort } from "@agency/core";
import { SECRET_DEFINITIONS } from "@/lib/secrets/catalog";
import { storeSecret } from "@/lib/secrets/service";
import type { SecretProbes } from "@/lib/secrets/probes";
import { AI_PROFILES, AI_PROVIDERS, AI_SETTING_KEY, DEFAULT_AI_SETTINGS, type AiSettings } from "./profiles";

/*
 * Ajustes de IA: proveedor, perfil de modelo y presupuesto diario (docs/06, nivel 1; docs/05, F4).
 * La clave del proveedor es un secreto de nivel 1 (`ai.anthropic.api_key`), probado antes de guardar.
 */

export interface AiDeps {
  instance: InstanceRepository;
  secrets: SecretsAdminPort;
  probes: SecretProbes;
}

export const AiSettingsInput = z.object({
  provider: z.enum(["anthropic", "deepseek"]),
  profile: z.enum(["equilibrado", "economico"]),
  dailyBudgetUsd: z.coerce
    .number({ error: "El presupuesto es un número." })
    .min(0.5, "El presupuesto mínimo es 0,50 USD.")
    .max(1000, "El presupuesto máximo es 1.000 USD."),
});

export async function readAiSettings(instance: InstanceRepository): Promise<AiSettings> {
  const stored = await instance.getSetting<Partial<AiSettings>>(AI_SETTING_KEY);
  return { ...DEFAULT_AI_SETTINGS, ...(stored ?? {}) };
}

export type AiSaveResult = { ok: true; value: AiSettings } | { ok: false; error: string; fields?: Record<string, string> };

export async function saveAiSettings(deps: AiDeps, ctx: { membershipId: string | null; organizationId: string }, raw: unknown): Promise<AiSaveResult> {
  const parsed = AiSettingsInput.safeParse(raw);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) fields[String(issue.path[0] ?? "form")] ??= issue.message;
    return { ok: false, error: "Revisa los datos marcados.", fields };
  }
  const provider = AI_PROVIDERS.find((p) => p.value === parsed.data.provider);
  if (!provider?.available) return { ok: false, error: "Ese proveedor todavía no está disponible.", fields: { provider: "No disponible." } };

  const previous = await readAiSettings(deps.instance);
  const next: AiSettings = { provider: parsed.data.provider, profile: parsed.data.profile, dailyBudgetUsd: parsed.data.dailyBudgetUsd };
  await deps.instance.setSetting(AI_SETTING_KEY, next, ctx.membershipId);
  if (previous.profile !== next.profile) {
    const models = AI_PROFILES[next.profile].models;
    await deps.instance.addAiProfiles(
      ctx.organizationId,
      (Object.keys(models) as Array<keyof typeof models>).map((role) => ({ role, provider: next.provider, model: models[role] })),
      ctx.membershipId,
    );
  }
  return { ok: true, value: next };
}

/** Clave del proveedor: prueba y guarda (o solo prueba). Reutiliza la lógica de secretos. */
export type StoreAiKeyResult =
  | { ok: true; detail: string; fingerprint?: string; replaced?: boolean }
  | { ok: false; reason: string };

export async function storeAiKey(
  deps: AiDeps,
  ctx: { membershipId: string | null; organizationId: string },
  input: { value: string; intent: "probe" | "save" },
): Promise<StoreAiKeyResult> {
  const value = input.value.trim();
  if (value.length === 0) return { ok: false, reason: "Escribe la clave." };
  if (value.length > SECRET_DEFINITIONS["ai.anthropic.api_key"].maxLength) return { ok: false, reason: "La clave es demasiado larga." };
  if (input.intent === "probe") {
    const probe = await deps.probes.check({ name: "ai.anthropic.api_key", value });
    return probe.ok ? { ok: true, detail: probe.detail } : { ok: false, reason: probe.reason };
  }
  const outcome = await storeSecret(deps, { organizationId: ctx.organizationId, membershipId: ctx.membershipId, name: "ai.anthropic.api_key", value });
  if (!outcome.ok) return { ok: false, reason: outcome.reason };
  return { ok: true, detail: outcome.detail, fingerprint: outcome.fingerprint, replaced: outcome.replaced };
}
