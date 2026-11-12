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

/** Estado del formulario de alta de gateway Baileys. Sin valor de secreto compartido. */
export interface BaileysGatewayState {
  ok: boolean;
  error?: string;
  fields?: Record<string, string>;
  values?: { displayName: string };
  detail?: string;
  fingerprint?: string;
  keyVersion?: number;
  /** Valor del secreto compartido en texto plano. Solo se muestra una vez tras la creación. */
  sharedSecret?: string;
}

export const INITIAL_BAILEYS_STATE: BaileysGatewayState = { ok: false };
