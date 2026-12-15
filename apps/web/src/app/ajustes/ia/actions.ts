"use server";

import { revalidatePath } from "next/cache";
import { adminGate, gateError, type AdminGate } from "@/lib/secrets/admin";
import { globalFetch } from "@/lib/ai/adapter";
import {
  createAiConnection,
  deleteAiConnection,
  listSavedConnectionModels,
  probeNewConnection,
  probeSavedConnection,
  saveAiSettings,
  type AiCtx,
  type AiDeps,
} from "./service";
import type {
  AiSettingsFormState,
  ConnectionActionState,
  ConnectionFormState,
  ModelsListState,
} from "./state";

/*
 * Acciones de /ajustes/ia. Cada una vuelve a pasar `adminGate()` (sesión y `admin:manage`) antes de
 * tocar nada. Ninguna respuesta contiene la clave del proveedor: ni en éxito, ni en error.
 */

type OkGate = Extract<AdminGate, { kind: "ok" }>;

function depsOf(gate: OkGate): AiDeps {
  return {
    instance: gate.container.instance,
    secrets: gate.secrets,
    reader: gate.container.secretsPort,
    fetch: globalFetch,
  };
}

function ctxOf(gate: OkGate): AiCtx {
  return { organizationId: gate.session.organizationId, membershipId: gate.session.membershipId };
}

function text(formData: FormData, key: string): string | undefined {
  const value = formData.get(key);
  return typeof value === "string" ? value : undefined;
}

/** Alta de conexión. `intent=probe` solo prueba; `intent=save` prueba y guarda cifrado. */
export async function saveAiConnectionAction(_prev: ConnectionFormState, formData: FormData): Promise<ConnectionFormState> {
  const gate = await adminGate();
  if (gate.kind !== "ok") return { ok: false, error: gateError(gate) };
  const raw = {
    name: text(formData, "name"),
    preset: text(formData, "preset"),
    baseUrl: text(formData, "baseUrl"),
    apiKey: text(formData, "apiKey"),
    testModel: text(formData, "testModel"),
  };
  if (text(formData, "intent") !== "save") {
    const probe = await probeNewConnection(depsOf(gate), raw);
    return probe.ok ? { ok: true, detail: probe.detail } : { ok: false, error: probe.error, ...(probe.fields ? { fields: probe.fields } : {}) };
  }
  const result = await createAiConnection(depsOf(gate), ctxOf(gate), raw);
  revalidatePath("/ajustes/ia");
  if (!result.ok) return { ok: false, error: result.error, ...(result.fields ? { fields: result.fields } : {}) };
  return { ok: true, detail: `Conexión "${result.connection.name}" guardada. ${result.detail}`, fingerprint: result.fingerprint, connectionId: result.connection.id };
}

/** Prueba una conexión guardada (sin modelo de prueba: usa el primero de la lista). */
export async function probeAiConnectionAction(_prev: ConnectionActionState, formData: FormData): Promise<ConnectionActionState> {
  const gate = await adminGate();
  if (gate.kind !== "ok") return { ok: false, error: gateError(gate) };
  const result = await probeSavedConnection(depsOf(gate), ctxOf(gate), text(formData, "connectionId") ?? "");
  return result.ok ? { ok: true, detail: result.detail } : { ok: false, error: result.error };
}

/** Lista de modelos de una conexión guardada, para elegir modelo por etapa. */
export async function loadAiModelsAction(_prev: ModelsListState, formData: FormData): Promise<ModelsListState> {
  const gate = await adminGate();
  if (gate.kind !== "ok") return { ok: false, error: gateError(gate) };
  const connectionId = text(formData, "connectionId") ?? "";
  const result = await listSavedConnectionModels(depsOf(gate), ctxOf(gate), connectionId);
  if (!result.ok) return { ok: false, error: result.error, connectionId };
  return { ok: true, connectionId, connectionName: result.connectionName, models: result.models };
}

/** Elimina una conexión, su secreto, y la deja fuera del motor si era la activa. */
export async function deleteAiConnectionAction(_prev: ConnectionActionState, formData: FormData): Promise<ConnectionActionState> {
  const gate = await adminGate();
  if (gate.kind !== "ok") return { ok: false, error: gateError(gate) };
  const result = await deleteAiConnection(depsOf(gate), ctxOf(gate), text(formData, "connectionId") ?? "");
  revalidatePath("/ajustes/ia");
  return result.ok ? { ok: true, detail: "Conexión eliminada." } : { ok: false, error: result.error };
}

/** Conexión activa, modelo por etapa y presupuesto diario. */
export async function saveAiSettingsAction(_prev: AiSettingsFormState, formData: FormData): Promise<AiSettingsFormState> {
  const gate = await adminGate();
  if (gate.kind !== "ok") return { ok: false, error: gateError(gate) };
  const result = await saveAiSettings(depsOf(gate), ctxOf(gate), {
    connectionId: text(formData, "connectionId"),
    analyzer: text(formData, "analyzer"),
    generator: text(formData, "generator"),
    validator: text(formData, "validator"),
    dailyBudgetUsd: text(formData, "dailyBudgetUsd"),
  });
  revalidatePath("/ajustes/ia");
  if (!result.ok) return { ok: false, error: result.error, ...(result.fields ? { fields: result.fields } : {}) };
  return { ok: true, saved: result.value };
}
