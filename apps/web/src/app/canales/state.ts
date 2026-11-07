/** Estado de los formularios de /canales. Los valores de credenciales nunca forman parte del estado. */
export interface ChannelFormState {
  ok: boolean;
  error?: string;
  fields?: Record<string, string>;
  /** Campos no secretos para repoblar el formulario tras un error. */
  values?: { displayName: string; phoneNumberId: string };
  detail?: string;
  fingerprint?: string;
  replaced?: boolean;
}

export const INITIAL_CHANNEL_STATE: ChannelFormState = { ok: false };
