"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { isSecretName } from "@/lib/secrets/catalog";
import { decideSetupAccess, SETUP_GATE_COOKIE, SETUP_GATE_TTL_MS, signGate, tokenMatches } from "./access";
import { setupAttempts } from "./attempts";
import { setupGateOpen } from "./gate-server";
import { setupDepsFor } from "./deps";
import type { ActionState } from "./state";
import {
  completeStep,
  createOwnerStep,
  instanceStep,
  secretStep,
  type SetupDeps,
  type StepResult,
} from "./service";

/*
 * Acciones de /setup (docs/06, sección 3.2). Cada acción vuelve a comprobar el acceso: el asistente
 * no confía en que la página haya filtrado nada. Sin cookie de autorización (con SETUP_TOKEN) o con
 * la instalación cerrada, no hace nada. Ningún resultado incluye valores de secretos.
 */

async function depsOrError(): Promise<{ deps: SetupDeps } | { error: ActionState }> {
  const access = decideSetupAccess(process.env, await setupGateOpen());
  if (access === "not_found") return { error: { ok: false, error: "Página no disponible." } };
  if (access === "token_required") return { error: { ok: false, error: "Introduce primero el token de instalación." } };
  const runtime = await getRuntime();
  const deps = runtime.mode === "live" ? setupDepsFor(runtime.container, process.env) : null;
  if (!deps) return { error: { ok: false, error: "El asistente necesita DATA_MODE=live y la clave maestra." } };
  return { deps };
}

function toState(result: StepResult): ActionState {
  return result.ok ? { ok: true } : { ok: false, error: result.error, ...(result.fields ? { fields: result.fields } : {}) };
}

/** Paso 2: token de instalación. Límite de 5 intentos por minuto; éxito = cookie firmada de 30 minutos. */
export async function submitSetupToken(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const token = process.env.SETUP_TOKEN;
  if (!token) return { ok: false, error: "Esta instalación no pide código de instalación." };
  if (!setupAttempts().tryAttempt(Date.now())) {
    return { ok: false, error: "Demasiados intentos. Espera un minuto y vuelve a probar." };
  }
  const provided = String(formData.get("token") ?? "");
  if (!tokenMatches(token, provided)) return { ok: false, error: "Token incorrecto." };
  const expiresAt = Date.now() + SETUP_GATE_TTL_MS;
  (await cookies()).set(SETUP_GATE_COOKIE, signGate(token, expiresAt), {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/setup",
    maxAge: SETUP_GATE_TTL_MS / 1000,
  });
  redirect("/setup");
}

/** Paso 3: propietario. Al terminar vuelve a /setup, que muestra el paso siguiente. */
export async function createOwnerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await depsOrError();
  if ("error" in ctx) return ctx.error;
  const result = await createOwnerStep(ctx.deps, {
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!result.ok) return toState(result);
  redirect("/setup");
}

/** Paso 4: datos de la instancia. */
export async function saveInstanceAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await depsOrError();
  if ("error" in ctx) return ctx.error;
  const result = await instanceStep(ctx.deps, {
    instanceName: formData.get("instanceName"),
    agencyName: formData.get("agencyName"),
    timezone: formData.get("timezone"),
    language: formData.get("language"),
  });
  if (!result.ok) return toState(result);
  redirect("/setup");
}

/** Paso 5: un secreto. `intent` = "probe" (solo prueba) o "save" (prueba y guarda). */
export async function secretStepAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await depsOrError();
  if ("error" in ctx) return ctx.error;
  const name = formData.get("name");
  if (!isSecretName(name)) return { ok: false, error: "Secreto desconocido." };
  const intent = formData.get("intent") === "save" ? "save" : "probe";
  const result = await secretStep(ctx.deps, { name, value: String(formData.get("value") ?? ""), action: intent });
  revalidatePath("/setup");
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, detail: result.value.detail, ...(result.value.fingerprint ? { fingerprint: result.value.fingerprint } : {}), ...(result.value.replaced !== undefined ? { replaced: result.value.replaced } : {}) };
}

/** Paso 7: cierre. Devuelve `closed` para que la pantalla muestre el recordatorio de SETUP_TOKEN. */
export async function completeSetupAction(_prev: ActionState, _formData: FormData): Promise<ActionState> {
  const ctx = await depsOrError();
  if ("error" in ctx) return ctx.error;
  const result = await completeStep(ctx.deps);
  if (!result.ok) return toState(result);
  return { ok: true, closed: true };
}
