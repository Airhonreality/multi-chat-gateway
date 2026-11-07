/** Estado que devuelven las acciones de /setup a los formularios (sin valores de secretos). */
export interface ActionState {
  ok: boolean;
  error?: string;
  fields?: Record<string, string>;
  detail?: string;
  fingerprint?: string;
  replaced?: boolean;
  closed?: boolean;
}

export const INITIAL_STATE: ActionState = { ok: false };
