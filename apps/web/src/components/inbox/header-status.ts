import { etiquetaDelEstado, type EstadoCanal } from "@/app/canales/estado-canal";
import { strings } from "@/lib/strings";
import type { InboxStatus } from "./three-column-inbox";

export interface HeaderConnection {
  label: string;
  variant: "default" | "outline" | "destructive";
}

/**
 * Estado del canal de WhatsApp de la organización para la cabecera (CG-03). Es el mismo estado único que
 * Canales y /sources (estadoDelCanal):
 * - "none": no existe ningún canal.
 * - "unchecked": hay canal que no se puede comprobar desde aquí (p. ej. Cloud API) o no hay dato.
 * - el resto: el estado de estadoDelCanal (conectado, escanear_qr, reconectando, sin_gateway, error).
 */
export type ChannelState = EstadoCanal | "none" | "unchecked";

/** Lectura cruda del servidor. `estado` es el estado único; `gatewayOnline` solo si no hay estado. */
export interface ChannelReading {
  hasChannel: boolean;
  gatewayOnline: boolean | null;
  estado?: EstadoCanal;
}

/** Decisión pura: convierte la lectura del servidor en el estado que muestra la cabecera. */
export function channelStateOf(reading: ChannelReading): ChannelState {
  if (!reading.hasChannel) return "none";
  if (reading.estado) return reading.estado;
  if (reading.gatewayOnline === null) return "unchecked";
  return reading.gatewayOnline ? "conectado" : "sin_gateway";
}

/**
 * Estado que muestra la cabecera de la bandeja. Combina la lectura bandeja↔servidor ("idle",
 * "loading", "error", "disconnected") con el estado real del canal. "Conectado" solo si el canal
 * confirma conexión; nunca lo afirma sin dato.
 */
export function headerConnection(status: InboxStatus, channel: ChannelState = "unchecked"): HeaderConnection {
  switch (status) {
    case "loading":
      return { label: strings.inbox.headerChecking, variant: "outline" };
    // Un fallo al leer la bandeja no significa que el canal esté caído: no se etiqueta como "Sin conexión".
    case "error":
      return { label: strings.inbox.headerError, variant: "destructive" };
    case "disconnected":
      return { label: strings.inbox.headerOffline, variant: "destructive" };
    case "idle":
      switch (channel) {
        case "none":
          return { label: strings.inbox.headerNoChannel, variant: "outline" };
        case "unchecked":
          return { label: strings.inbox.headerUnchecked, variant: "outline" };
        case "conectado":
          return { label: etiquetaDelEstado(channel), variant: "default" };
        case "sin_gateway":
        case "error":
          return { label: etiquetaDelEstado(channel), variant: "destructive" };
        case "escanear_qr":
        case "reconectando":
          return { label: etiquetaDelEstado(channel), variant: "outline" };
      }
  }
}
