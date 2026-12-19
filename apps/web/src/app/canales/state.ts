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
 * Tiempo máximo (ms) para que un gateway recién arrancado esté en línea o tenga QR. Pasado este tiempo, el
 * botón "Conectar" vuelve a estar disponible y el siguiente clic reinicia el gateway (ver gateway-arranque.ts
 * y whatsapp-wizard.tsx). Está aquí porque lo usa el cliente y no debe arrastrar módulos de Node.
 */
export const LIMITE_ARRANQUE_MS = 90_000;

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

/** Resultado de "Conectar WhatsApp": el gateway está arrancando (o ya lo estaba). Sin código ni secretos. */
export interface ConnectGatewayState {
  ok: boolean;
  error?: string;
  arrancando?: boolean;
}

export const INITIAL_CONNECT_STATE: ConnectGatewayState = { ok: false };

/** Resultado de "Reiniciar WhatsApp" o "Detener WhatsApp". `error` es el motivo (la pantalla añade "No se pudo: "). */
export interface ControlGatewayState {
  ok: boolean;
  accion?: "reiniciar" | "detener";
  error?: string;
}

export const INITIAL_CONTROL_STATE: ControlGatewayState = { ok: false };

/** Resultado de "Aprobar dispositivo" (código de dispositivo del gateway, ADR-017). Sin credenciales. */
export interface DeviceApprovalState {
  ok: boolean;
  error?: string;
}

export const INITIAL_DEVICE_APPROVAL_STATE: DeviceApprovalState = { ok: false };
