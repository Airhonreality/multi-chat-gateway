import type { AiSettings } from "./profiles";

/** Estado de los formularios de /ajustes/ia (fuera de actions.ts: un archivo "use server" solo exporta funciones). */
export interface AiFormState {
  ok: boolean;
  error?: string;
  fields?: Record<string, string>;
  saved?: AiSettings;
}

export const INITIAL_AI_FORM_STATE: AiFormState = { ok: false };
