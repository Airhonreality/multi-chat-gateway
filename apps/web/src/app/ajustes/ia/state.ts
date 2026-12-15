import type { ProviderModel } from "@agency/llm-provider";
import type { AiSettings } from "./profiles";

/*
 * Estado de los formularios de /ajustes/ia. Fuera de actions.ts: un archivo "use server" solo exporta
 * funciones. Ningún estado contiene la clave del proveedor.
 */

/** Alta o prueba de una conexión (intent=probe no guarda; intent=save prueba y guarda). */
export interface ConnectionFormState {
  ok: boolean;
  error?: string;
  fields?: Record<string, string>;
  detail?: string;
  fingerprint?: string;
  connectionId?: string;
}

/** Acción simple sobre una conexión: probar o eliminar. */
export interface ConnectionActionState {
  ok: boolean;
  error?: string;
  detail?: string;
}

/** Listado de modelos de una conexión. `connectionId` permite descartar resultados de otra conexión. */
export interface ModelsListState {
  ok: boolean;
  error?: string;
  connectionId?: string;
  connectionName?: string;
  models?: ProviderModel[];
}

export interface AiSettingsFormState {
  ok: boolean;
  error?: string;
  fields?: Record<string, string>;
  saved?: AiSettings;
}

export const INITIAL_CONNECTION_FORM_STATE: ConnectionFormState = { ok: false };
export const INITIAL_CONNECTION_ACTION_STATE: ConnectionActionState = { ok: false };
export const INITIAL_MODELS_LIST_STATE: ModelsListState = { ok: false };
export const INITIAL_AI_SETTINGS_FORM_STATE: AiSettingsFormState = { ok: false };
