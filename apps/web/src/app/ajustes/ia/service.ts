import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { InstanceRepository } from "@agency/db";
import type { SecretsAdminPort, SecretsPort } from "@agency/core";
import { listModels, type ProviderFetchLike as FetchLike, type ProviderModel } from "@agency/llm-provider";
import { failureText, probeAccess } from "../../../lib/ai/probe";
import {
  AI_CONNECTIONS_KEY,
  AI_CONNECTIONS_MAX,
  AI_PRESETS,
  AI_PRESET_IDS,
  AI_ROLES,
  AI_SETTING_KEY,
  DEFAULT_AI_SETTINGS,
  EMPTY_AI_MODELS,
  aiConnectionSecretName,
  type AiConnection,
  type AiModels,
  type AiPresetId,
  type AiSettings,
} from "./profiles";

/*
 * Conexiones de proveedor de IA y ajustes del motor (docs/decisions/e14-agentes-mcp.md, sección 1).
 *
 * Reglas de este módulo:
 *  - La clave entra por parámetro, se prueba y se guarda cifrada. Nunca sale: ninguna respuesta,
 *    ningún mensaje de error ni ningún log contiene su valor. Los errores del proveedor se traducen
 *    a textos fijos por código; el texto libre del proveedor no se muestra.
 *  - La lectura en claro (`reader.get`) solo la usa el servidor, en resolveAiAdapterFor (lib/ai).
 *  - Los permisos se comprueban en las acciones (actions.ts), no aquí.
 */

/** Lo que este módulo necesita de los ajustes persistidos (app_settings). */
export type AiInstancePort = Pick<InstanceRepository, "getSetting" | "setSetting" | "addAiProfiles">;

export interface AiDeps {
  instance: AiInstancePort;
  /** Escritura, metadatos y revocación de secretos. */
  secrets: SecretsAdminPort;
  /** Lectura en claro: solo para llamar al proveedor desde el servidor. */
  reader: SecretsPort;
  fetch: FetchLike;
  /** Tiempo máximo por llamada de prueba o de listado. */
  timeoutMs?: number;
}

export interface AiCtx {
  organizationId: string;
  membershipId: string | null;
}

const PROBE_TIMEOUT_MS = 15_000;

const NameSchema = z
  .string({ error: "Pon un nombre para la conexión." })
  .trim()
  .min(1, "Pon un nombre para la conexión.")
  .max(60, "El nombre es demasiado largo (máximo 60 caracteres).");

const ApiKeySchema = z
  .string({ error: "Pega la clave del proveedor." })
  .trim()
  .min(1, "Pega la clave del proveedor.")
  .max(512, "La clave es demasiado larga.")
  .refine((v) => !/\s/.test(v), "La clave no puede contener espacios.");

const TestModelSchema = z.string().trim().max(200, "El modelo de prueba es demasiado largo.").optional();

export const NewConnectionInput = z.object({
  name: NameSchema,
  preset: z.enum(AI_PRESET_IDS, { error: "Elige un proveedor." }),
  baseUrl: z.string().trim().max(300).optional(),
  apiKey: ApiKeySchema,
  testModel: TestModelSchema,
});

export type ConnectionFieldErrors = Record<string, string>;

export type NewConnectionValues = z.infer<typeof NewConnectionInput>;

/** Normaliza la URL base: presets fijos; personalizado exige https (o http solo en localhost). */
export function resolveBaseUrl(preset: AiPresetId, raw: string | undefined): { ok: true; value: string } | { ok: false; message: string } {
  const fixed = AI_PRESETS[preset].baseUrl;
  if (fixed !== null) return { ok: true, value: fixed };
  const text = (raw ?? "").trim().replace(/\/+$/, "");
  if (text === "") return { ok: false, message: "Escribe la URL base del proveedor." };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, message: "La URL base no es válida." };
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return { ok: false, message: "La URL base debe empezar por https://." };
  }
  if (url.username || url.password || url.search || url.hash) {
    return { ok: false, message: "La URL base no puede llevar credenciales, consulta ni fragmento." };
  }
  return { ok: true, value: text };
}

const ConnectionRecord = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  preset: z.enum(AI_PRESET_IDS),
  baseUrl: z.string().min(1),
  secretName: z.string().min(1),
  createdAt: z.string(),
});

/** Lee las conexiones guardadas; descarta entradas con forma inválida. */
export async function readAiConnections(instance: AiInstancePort): Promise<AiConnection[]> {
  const stored = await instance.getSetting<{ connections?: unknown }>(AI_CONNECTIONS_KEY);
  const list = Array.isArray(stored?.connections) ? stored.connections : [];
  const out: AiConnection[] = [];
  for (const raw of list) {
    const parsed = ConnectionRecord.safeParse(raw);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** Ajustes activos. Lo que falte (o tenga forma antigua) toma el valor por defecto. */
export async function readAiSettings(instance: AiInstancePort): Promise<AiSettings> {
  const stored = await instance.getSetting<Partial<AiSettings>>(AI_SETTING_KEY);
  const models: AiModels = { ...EMPTY_AI_MODELS };
  for (const role of AI_ROLES) {
    const value = stored?.models?.[role];
    if (typeof value === "string" && value.trim() !== "") models[role] = value;
  }
  const budget = stored?.dailyBudgetUsd;
  return {
    connectionId: typeof stored?.connectionId === "string" && stored.connectionId !== "" ? stored.connectionId : null,
    models,
    dailyBudgetUsd: typeof budget === "number" && Number.isFinite(budget) && budget > 0 ? budget : DEFAULT_AI_SETTINGS.dailyBudgetUsd,
  };
}

export type CreateConnectionResult =
  | { ok: true; connection: AiConnection; fingerprint: string; detail: string }
  | { ok: false; error: string; fields?: ConnectionFieldErrors };

function firstIssues(error: z.ZodError): ConnectionFieldErrors {
  const fields: ConnectionFieldErrors = {};
  for (const issue of error.issues) fields[String(issue.path[0] ?? "form")] ??= issue.message;
  return fields;
}

/** Prueba la conexión con la clave escrita en el formulario, sin guardar nada. */
export async function probeNewConnection(deps: AiDeps, raw: unknown): Promise<{ ok: true; detail: string } | { ok: false; error: string; fields?: ConnectionFieldErrors }> {
  const parsed = NewConnectionInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Revisa los datos marcados.", fields: firstIssues(parsed.error) };
  const baseUrl = resolveBaseUrl(parsed.data.preset, parsed.data.baseUrl);
  if (!baseUrl.ok) return { ok: false, error: baseUrl.message, fields: { baseUrl: baseUrl.message } };
  const probe = await probeAccess({
    baseUrl: baseUrl.value,
    apiKey: parsed.data.apiKey,
    model: parsed.data.testModel,
    timeoutMs: deps.timeoutMs ?? PROBE_TIMEOUT_MS,
    fetch: deps.fetch,
  });
  if (!probe.ok) return { ok: false, error: probe.reason };
  return { ok: true, detail: `La conexión responde. Modelo de prueba: ${probe.model}.` };
}

/** Prueba y, si pasa, guarda la conexión: clave cifrada en `secrets` y referencia en app_settings. */
export async function createAiConnection(deps: AiDeps, ctx: AiCtx, raw: unknown): Promise<CreateConnectionResult> {
  const parsed = NewConnectionInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Revisa los datos marcados.", fields: firstIssues(parsed.error) };
  const baseUrl = resolveBaseUrl(parsed.data.preset, parsed.data.baseUrl);
  if (!baseUrl.ok) return { ok: false, error: baseUrl.message, fields: { baseUrl: baseUrl.message } };

  const connections = await readAiConnections(deps.instance);
  if (connections.length >= AI_CONNECTIONS_MAX) {
    return { ok: false, error: `Ya hay ${AI_CONNECTIONS_MAX} conexiones. Elimina una antes de añadir otra.` };
  }

  const probe = await probeAccess({
    baseUrl: baseUrl.value,
    apiKey: parsed.data.apiKey,
    model: parsed.data.testModel,
    timeoutMs: deps.timeoutMs ?? PROBE_TIMEOUT_MS,
    fetch: deps.fetch,
  });
  if (!probe.ok) return { ok: false, error: probe.reason };

  const id = randomUUID();
  const secretName = aiConnectionSecretName(id);
  const put = await deps.secrets.put({ organizationId: ctx.organizationId, name: secretName }, parsed.data.apiKey, {
    membershipId: ctx.membershipId,
  });
  const connection: AiConnection = {
    id,
    name: parsed.data.name,
    preset: parsed.data.preset,
    baseUrl: baseUrl.value,
    secretName,
    createdAt: new Date().toISOString(),
  };
  try {
    await deps.instance.setSetting(AI_CONNECTIONS_KEY, { connections: [...connections, connection] }, ctx.membershipId);
  } catch {
    // Sin referencia en ajustes, el secreto recién guardado no sirve a nadie: se revoca.
    await deps.secrets.revoke({ organizationId: ctx.organizationId, name: secretName });
    return { ok: false, error: "No se pudo guardar la conexión. Inténtalo de nuevo." };
  }
  return {
    ok: true,
    connection,
    fingerprint: put.fingerprint,
    detail: `La conexión responde. Modelo de prueba: ${probe.model}.`,
  };
}

/** Prueba una conexión guardada con su clave cifrada. La clave se lee aquí y no sale de esta función. */
export async function probeSavedConnection(
  deps: AiDeps,
  ctx: AiCtx,
  connectionId: string,
  testModel?: string,
): Promise<{ ok: true; detail: string } | { ok: false; error: string }> {
  const connection = await findConnection(deps, connectionId);
  if (!connection.ok) return connection;
  const apiKey = await readKey(deps, ctx, connection.value.secretName);
  if (!apiKey.ok) return apiKey;
  const probe = await probeAccess({
    baseUrl: connection.value.baseUrl,
    apiKey: apiKey.value,
    model: testModel,
    timeoutMs: deps.timeoutMs ?? PROBE_TIMEOUT_MS,
    fetch: deps.fetch,
  });
  if (!probe.ok) return { ok: false, error: probe.reason };
  return { ok: true, detail: `La conexión responde. Modelo de prueba: ${probe.model}.` };
}

/** Lista de modelos del proveedor de una conexión guardada. Los modelos no son secretos. */
export async function listSavedConnectionModels(
  deps: AiDeps,
  ctx: AiCtx,
  connectionId: string,
): Promise<{ ok: true; models: ProviderModel[]; connectionName: string } | { ok: false; error: string }> {
  const connection = await findConnection(deps, connectionId);
  if (!connection.ok) return connection;
  const apiKey = await readKey(deps, ctx, connection.value.secretName);
  if (!apiKey.ok) return apiKey;
  const list = await listModels({
    baseUrl: connection.value.baseUrl,
    apiKey: apiKey.value,
    timeoutMs: deps.timeoutMs ?? PROBE_TIMEOUT_MS,
    fetch: deps.fetch,
  });
  if (!list.ok) return { ok: false, error: failureText(list.error.code) };
  return { ok: true, models: list.value, connectionName: connection.value.name };
}

/** Quita la conexión, revoca su secreto y, si era la activa, deja el motor en simulado. */
export async function deleteAiConnection(deps: AiDeps, ctx: AiCtx, connectionId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const connections = await readAiConnections(deps.instance);
  const target = connections.find((c) => c.id === connectionId);
  if (!target) return { ok: false, error: "Esa conexión ya no existe." };
  await deps.instance.setSetting(
    AI_CONNECTIONS_KEY,
    { connections: connections.filter((c) => c.id !== connectionId) },
    ctx.membershipId,
  );
  await deps.secrets.revoke({ organizationId: ctx.organizationId, name: target.secretName });
  const settings = await readAiSettings(deps.instance);
  if (settings.connectionId === connectionId) {
    await deps.instance.setSetting(AI_SETTING_KEY, { ...settings, connectionId: null, models: { ...EMPTY_AI_MODELS } }, ctx.membershipId);
  }
  return { ok: true };
}

const SettingsInput = z.object({
  dailyBudgetUsd: z.coerce
    .number({ error: "El presupuesto es un número." })
    .min(0.5, "El presupuesto mínimo es 0,50 USD.")
    .max(1000, "El presupuesto máximo es 1.000 USD."),
});

export type AiSaveResult = { ok: true; value: AiSettings } | { ok: false; error: string; fields?: Record<string, string> };

function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
}

/** Guarda conexión activa, modelo por etapa y presupuesto. Registra versiones de perfil cuando cambian los modelos. */
export async function saveAiSettings(deps: AiDeps, ctx: AiCtx, raw: Record<string, unknown>): Promise<AiSaveResult> {
  const budget = SettingsInput.safeParse({ dailyBudgetUsd: raw.dailyBudgetUsd });
  if (!budget.success) {
    return { ok: false, error: "Revisa los datos marcados.", fields: firstIssues(budget.error) };
  }
  const connectionId = clean(raw.connectionId);
  const models: AiModels = {
    analyzer: clean(raw.analyzer),
    generator: clean(raw.generator),
    validator: clean(raw.validator),
  };
  const connections = await readAiConnections(deps.instance);
  const connection = connectionId === null ? null : connections.find((c) => c.id === connectionId) ?? null;
  if (connectionId !== null && connection === null) {
    return { ok: false, error: "Esa conexión no existe.", fields: { connectionId: "Elige una conexión de la lista." } };
  }
  const anyModel = AI_ROLES.some((role) => models[role] !== null);
  if (connection === null && anyModel) {
    return { ok: false, error: "Elige una conexión para usar esos modelos.", fields: { connectionId: "Elige una conexión." } };
  }

  const previous = await readAiSettings(deps.instance);
  const next: AiSettings = {
    connectionId: connection?.id ?? null,
    models: connection === null ? { ...EMPTY_AI_MODELS } : models,
    dailyBudgetUsd: budget.data.dailyBudgetUsd,
  };
  await deps.instance.setSetting(AI_SETTING_KEY, next, ctx.membershipId);

  const changed = AI_ROLES.some((role) => previous.models[role] !== next.models[role]) || previous.connectionId !== next.connectionId;
  if (connection !== null && changed) {
    const rows = AI_ROLES.filter((role) => next.models[role] !== null).map((role) => ({
      role,
      provider: connection.preset,
      model: next.models[role] as string,
    }));
    if (rows.length > 0) await deps.instance.addAiProfiles(ctx.organizationId, rows, ctx.membershipId);
  }
  return { ok: true, value: next };
}

/*
 * Gestión de conexiones desde la CLI (`pnpm agentes proveedores`). Solo tocan la referencia en
 * app_settings: nunca reciben ni devuelven claves, y no borran secretos. La CLI comprueba antes que
 * el secreto existe (lo guarda `pnpm secrets:set`).
 */

export type RegistroErrorCodigo = "EXISTE" | "NO_ENCONTRADA" | "LIMITE";

export type RegistroResultado =
  | { ok: true; connection: AiConnection; activa: boolean }
  | { ok: false; codigo: RegistroErrorCodigo; error: string };

export interface DatosConexionRegistro {
  id: string;
  name: string;
  preset: AiPresetId;
  baseUrl: string;
  secretName: string;
}

export interface CambiosConexion {
  name?: string;
  baseUrl?: string;
  /** true: la hace la conexión activa del motor. false: la quita de activa si lo era. */
  activa?: boolean;
}

/** Añade una conexión, o la sustituye si `reemplazar` y ya existe el id. Conserva createdAt al sustituir. */
export async function registrarConexion(
  instance: AiInstancePort,
  ctx: Pick<AiCtx, "membershipId">,
  datos: DatosConexionRegistro & { reemplazar: boolean },
  now: Date = new Date(),
): Promise<RegistroResultado> {
  const conexiones = await readAiConnections(instance);
  const previa = conexiones.find((c) => c.id === datos.id);
  if (previa && !datos.reemplazar) {
    return { ok: false, codigo: "EXISTE", error: `Ya existe una conexión con id ${datos.id}. Usa --reemplazar para sustituirla.` };
  }
  if (!previa && conexiones.length >= AI_CONNECTIONS_MAX) {
    return { ok: false, codigo: "LIMITE", error: `Ya hay ${AI_CONNECTIONS_MAX} conexiones. Quita una antes de añadir otra.` };
  }
  const connection: AiConnection = {
    id: datos.id,
    name: datos.name,
    preset: datos.preset,
    baseUrl: datos.baseUrl,
    secretName: datos.secretName,
    createdAt: previa?.createdAt ?? now.toISOString(),
  };
  const siguiente = previa ? conexiones.map((c) => (c.id === datos.id ? connection : c)) : [...conexiones, connection];
  await instance.setSetting(AI_CONNECTIONS_KEY, { connections: siguiente }, ctx.membershipId);
  // Si la conexión activa cambia de proveedor o de URL, los modelos elegidos ya no son válidos.
  if (previa && (previa.preset !== connection.preset || previa.baseUrl !== connection.baseUrl)) {
    if ((await readAiSettings(instance)).connectionId === connection.id) {
      await vaciarModelos(instance, ctx);
    }
  }
  return { ok: true, connection, activa: await esConexionActiva(instance, connection.id) };
}

/** Cambia nombre, URL base o activación de una conexión existente. Solo toca lo indicado. */
export async function editarConexion(
  instance: AiInstancePort,
  ctx: Pick<AiCtx, "membershipId">,
  connectionId: string,
  cambios: CambiosConexion,
): Promise<RegistroResultado> {
  const conexiones = await readAiConnections(instance);
  const previa = conexiones.find((c) => c.id === connectionId);
  if (!previa) return { ok: false, codigo: "NO_ENCONTRADA", error: `No existe una conexión con id ${connectionId}.` };
  const connection: AiConnection = {
    ...previa,
    name: cambios.name ?? previa.name,
    baseUrl: cambios.baseUrl ?? previa.baseUrl,
  };
  if (connection.name !== previa.name || connection.baseUrl !== previa.baseUrl) {
    await instance.setSetting(
      AI_CONNECTIONS_KEY,
      { connections: conexiones.map((c) => (c.id === connectionId ? connection : c)) },
      ctx.membershipId,
    );
  }
  if (cambios.activa === true) await cambiarActiva(instance, ctx, connectionId);
  if (cambios.activa === false && (await esConexionActiva(instance, connectionId))) await cambiarActiva(instance, ctx, null);
  return { ok: true, connection, activa: await esConexionActiva(instance, connectionId) };
}

/** Quita la conexión de la lista. Si era la activa, el motor vuelve al simulador. No toca el secreto. */
export async function quitarConexion(
  instance: AiInstancePort,
  ctx: Pick<AiCtx, "membershipId">,
  connectionId: string,
): Promise<RegistroResultado> {
  const conexiones = await readAiConnections(instance);
  const previa = conexiones.find((c) => c.id === connectionId);
  if (!previa) return { ok: false, codigo: "NO_ENCONTRADA", error: `No existe una conexión con id ${connectionId}.` };
  await instance.setSetting(
    AI_CONNECTIONS_KEY,
    { connections: conexiones.filter((c) => c.id !== connectionId) },
    ctx.membershipId,
  );
  if (await esConexionActiva(instance, connectionId)) await cambiarActiva(instance, ctx, null);
  return { ok: true, connection: previa, activa: false };
}

async function esConexionActiva(instance: AiInstancePort, connectionId: string): Promise<boolean> {
  return (await readAiSettings(instance)).connectionId === connectionId;
}

/** Fija la conexión activa. Los modelos se vacían: pertenecen a la lista del proveedor anterior. */
async function cambiarActiva(instance: AiInstancePort, ctx: Pick<AiCtx, "membershipId">, connectionId: string | null): Promise<void> {
  const ajustes = await readAiSettings(instance);
  if (ajustes.connectionId === connectionId) return;
  await instance.setSetting(AI_SETTING_KEY, { ...ajustes, connectionId, models: { ...EMPTY_AI_MODELS } }, ctx.membershipId);
}

async function vaciarModelos(instance: AiInstancePort, ctx: Pick<AiCtx, "membershipId">): Promise<void> {
  const ajustes = await readAiSettings(instance);
  await instance.setSetting(AI_SETTING_KEY, { ...ajustes, models: { ...EMPTY_AI_MODELS } }, ctx.membershipId);
}

async function findConnection(deps: AiDeps, connectionId: string): Promise<{ ok: true; value: AiConnection } | { ok: false; error: string }> {
  const connections = await readAiConnections(deps.instance);
  const found = connections.find((c) => c.id === connectionId);
  return found ? { ok: true, value: found } : { ok: false, error: "Esa conexión ya no existe." };
}

async function readKey(deps: AiDeps, ctx: AiCtx, secretName: string): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
  try {
    const value = await deps.reader.get({ organizationId: ctx.organizationId, name: secretName });
    return { ok: true, value };
  } catch {
    // El mensaje del error puede venir de la capa de cifrado: no se reenvía.
    return { ok: false, error: "No hay clave guardada para esta conexión." };
  }
}
