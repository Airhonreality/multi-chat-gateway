import { z } from "zod";
import { InstallationStateError, type InstanceRepository, type InstallationStatus } from "@agency/db";
import type { SecretsAdminPort } from "@agency/core";
import { SECRET_DEFINITIONS, SECRET_NAMES, type SecretName } from "@/lib/secrets/catalog";
import { describeSecret, storeSecret, probeSecret } from "@/lib/secrets/service";
import type { ProbeResult, SecretProbes } from "@/lib/secrets/probes";

/*
 * Pasos 3 a 7 del asistente /setup (docs/06, sección 3.2). Lógica sin Next: recibe el repositorio y
 * los puertos, así se puede probar sin servidor. Cada paso valida su entrada, comprueba el estado de
 * la instalación y escribe lo mínimo. Ningún mensaje de error incluye valores.
 */

export interface SetupDeps {
  instance: InstanceRepository;
  secrets: SecretsAdminPort;
  probes: SecretProbes;
  /** Hash de contraseña en el formato de Better Auth. */
  hashPassword: (password: string) => Promise<string>;
}

export type StepResult<T = Record<string, never>> =
  | { ok: true; value: T }
  | { ok: false; error: string; fields?: Record<string, string> };

export const INSTANCE_SETTING_KEY = "instance";

export const OWNER_PROVISIONAL_AGENCY = "Agencia (pendiente de configurar)";

export const OwnerInput = z.object({
  name: z.string().trim().min(2, "Escribe tu nombre.").max(80),
  email: z.email("Escribe un correo válido.").max(254),
  password: z.string().min(12, "La contraseña tiene al menos 12 caracteres.").max(256),
});

export function isValidTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const InstanceInput = z.object({
  instanceName: z.string().trim().min(2, "Pon un nombre a la instalación.").max(120),
  agencyName: z.string().trim().min(2, "Escribe el nombre de la organización.").max(120),
  timezone: z.string().trim().refine(isValidTimezone, "Zona horaria no válida."),
  language: z.enum(["es", "en"], { error: "Idioma no válido." }),
});

function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    out[key] ??= issue.message;
  }
  return out;
}

/** Estado de la instalación con lo que la pantalla necesita para elegir el paso. */
export interface SetupState {
  status: InstallationStatus;
  ownerContext: { organizationId: string; membershipId: string } | null;
  instanceConfigured: boolean;
  secrets: Record<SecretName, { configured: boolean; fingerprint: string | null; keyVersion: number | null; updatedAt: Date | null }>;
}

export async function readSetupState(deps: SetupDeps): Promise<SetupState | null> {
  const installation = await deps.instance.getInstallation();
  if (!installation) return null;
  const ownerContext = await deps.instance.ownerContext();
  const instanceConfigured = ownerContext ? (await deps.instance.getSetting(INSTANCE_SETTING_KEY)) !== null : false;
  const secrets = {} as SetupState["secrets"];
  for (const name of SECRET_NAMES) {
    const meta = ownerContext ? await describeSecret(deps, ownerContext.organizationId, name) : null;
    secrets[name] = {
      configured: meta !== null,
      fingerprint: meta?.fingerprint ?? null,
      keyVersion: meta?.keyVersion ?? null,
      updatedAt: meta?.createdAt ?? null,
    };
  }
  return { status: installation.status, ownerContext, instanceConfigured, secrets };
}

/** Paso 3: propietario (usuario, credencial y membresía `owner`). Solo desde `pending`. */
export async function createOwnerStep(deps: SetupDeps, raw: unknown): Promise<StepResult<{ organizationId: string }>> {
  const parsed = OwnerInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Revisa los datos marcados.", fields: fieldErrors(parsed.error) };
  const installation = await deps.instance.getInstallation();
  if (!installation) return { ok: false, error: "La base no está preparada: ejecuta las migraciones." };
  if (installation.status !== "pending") {
    return { ok: false, error: "Esta instalación ya tiene propietario. Inicia sesión en /acceso." };
  }
  try {
    const owner = await deps.instance.createOwner({
      organizationName: OWNER_PROVISIONAL_AGENCY,
      timezone: "UTC",
      email: parsed.data.email.toLowerCase(),
      name: parsed.data.name,
      passwordHash: await deps.hashPassword(parsed.data.password),
    });
    return { ok: true, value: { organizationId: owner.organizationId } };
  } catch (error) {
    if (error instanceof InstallationStateError) {
      return { ok: false, error: "Esta instalación ya tiene propietario. Inicia sesión en /acceso." };
    }
    throw error;
  }
}

/** Paso 4: datos de la instancia (nombre, agencia, zona horaria, idioma). Desde `owner_created`. */
export async function instanceStep(deps: SetupDeps, raw: unknown): Promise<StepResult> {
  const parsed = InstanceInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Revisa los datos marcados.", fields: fieldErrors(parsed.error) };
  const state = await readSetupState(deps);
  if (!state || !state.ownerContext) return { ok: false, error: "Primero crea el propietario." };
  if (state.status !== "owner_created") return { ok: false, error: "La instalación ya está cerrada." };
  const { instanceName, agencyName, timezone, language } = parsed.data;
  await deps.instance.updateOrganization(state.ownerContext.organizationId, { name: agencyName, timezone }, null);
  await deps.instance.setSetting(INSTANCE_SETTING_KEY, { instanceName, agencyName, timezone, language }, null);
  return { ok: true, value: {} };
}

/** Paso 5: un secreto de nivel 1. `probe` solo prueba; `save` prueba y guarda. Desde `owner_created`. */
export async function secretStep(
  deps: SetupDeps,
  input: { name: string; value: string; action: "probe" | "save" },
): Promise<StepResult<{ detail: string; fingerprint?: string; replaced?: boolean }>> {
  if (!(SECRET_NAMES as readonly string[]).includes(input.name)) return { ok: false, error: "Secreto desconocido." };
  const name = input.name as SecretName;
  const value = input.value.trim();
  const max = SECRET_DEFINITIONS[name].maxLength;
  if (value.length === 0) return { ok: false, error: "Escribe el valor antes de probar o guardar." };
  if (value.length > max) return { ok: false, error: `El valor es demasiado largo (máximo ${max}).` };
  const state = await readSetupState(deps);
  if (!state || !state.ownerContext) return { ok: false, error: "Primero crea el propietario." };
  if (state.status !== "owner_created") return { ok: false, error: "La instalación ya está cerrada." };
  const { organizationId, membershipId } = state.ownerContext;

  if (input.action === "probe") {
    const probe: ProbeResult = await probeSecret(deps, { name, value });
    return probe.ok ? { ok: true, value: { detail: probe.detail } } : { ok: false, error: probe.reason };
  }
  const outcome = await storeSecret(deps, { organizationId, membershipId, name, value });
  if (!outcome.ok) return { ok: false, error: outcome.reason };
  return { ok: true, value: { detail: outcome.detail, fingerprint: outcome.fingerprint, replaced: outcome.replaced } };
}

/** Paso 7: cierre. Requiere datos de la instancia. Pasa a `completed` de forma permanente. */
export async function completeStep(deps: SetupDeps): Promise<StepResult> {
  const state = await readSetupState(deps);
  if (!state || !state.ownerContext) return { ok: false, error: "Primero crea el propietario." };
  if (state.status === "completed") return { ok: false, error: "La instalación ya está cerrada." };
  if (!state.instanceConfigured) return { ok: false, error: "Completa los datos de la instalación antes de cerrar." };
  try {
    await deps.instance.completeInstallation(state.ownerContext.organizationId, null);
  } catch (error) {
    if (error instanceof InstallationStateError) return { ok: false, error: "La instalación ya está cerrada." };
    throw error;
  }
  return { ok: true, value: {} };
}
