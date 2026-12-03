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

/**
 * Estado del alta de gateway Baileys y de la regeneración del comando de emparejamiento. No lleva el
 * secreto compartido: el gateway lo recibe al canjear el código (D1).
 */
export interface BaileysGatewayState {
  ok: boolean;
  error?: string;
  fields?: Record<string, string>;
  values?: { displayName: string };
  detail?: string;
  /** Comando único de emparejamiento (contiene un token de un solo uso). */
  command?: string;
  /** Hora ISO de caducidad del token del comando. */
  expiresAt?: string;
}

export const INITIAL_BAILEYS_STATE: BaileysGatewayState = { ok: false };
