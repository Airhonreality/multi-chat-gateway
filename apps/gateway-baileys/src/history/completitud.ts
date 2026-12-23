/**
 * Completitud de un chat del historial (D120).
 *
 * Un chat es `complete` si su backfill antiguo está completo (completo_backfill, que solo escribe el backfill) y no tiene un
 * hueco registrado sin recuperar. Un hueco registrado es un chat `partial` con un motivo de la lista cerrada
 * (MOTIVOS_RECUPERACION). Un chat pasa a `partial` solo si hay un hueco detectado y no recuperado.
 *
 * La marca `sin_ancla_superior` sin tráfico (ancla superior NULL) no es un hueco: la dejó el armado de D119 en chats que no
 * tuvieron tráfico tras reconectar, y un chat sin tráfico no tiene nada que recuperar. Por eso no cuenta como hueco.
 *
 * Un hueco detectado por la regla de huecos.ts (WhatsApp conoce actividad posterior al último mensaje del gateway) también
 * pasa el chat a partial, con motivo ventana_sin_recuperar. Un chat no verificable (sin datos) conserva su estado.
 *
 * Funciones puras: las usan la recuperación tras un apagón (recuperacion.ts), la revisión en vivo (service.ts) y el
 * recálculo único de la base (store.ts).
 */
import type { ChatState } from "./store";
import { evaluarHuecos, MOTIVO_HUECO_SIN_RECUPERAR } from "./huecos";

export { MOTIVO_HUECO_SIN_RECUPERAR } from "./huecos";

/** Motivos de un hueco no recuperado (lista cerrada, D115 y D120). La recuperación los usa como resultado. */
export const MOTIVOS_RECUPERACION = [
  "sin_ancla_superior",
  "ancla_inferior_no_encontrada",
  "tope_profundidad",
  "tope_tiempo",
  "sin_bloque_on_demand",
  "hora_invalida",
] as const;
export type MotivoRecuperacion = (typeof MOTIVOS_RECUPERACION)[number];

/** Lo que hace falta de un chat para decidir su completitud. */
export interface DatosCompletitud {
  state: ChatState;
  motivo: string | null;
  completoBackfill: boolean;
  anclaSuperiorKey: string | null;
  anclaSuperiorTs: number | null;
  /** Actividad del chat según WhatsApp, en segundos (R5). Ausente o null: no verificable. */
  waConversationTs?: number | null;
  /** Mensaje más reciente conocido por el gateway, en segundos (R5). Ausente o null: no verificable. */
  newestTs?: number | null;
}

/** Estado y motivo que corresponden a un chat. */
export interface EstadoChat {
  state: ChatState;
  motivo: string | null;
}

/** Estado que da la completitud: complete, o partial con su motivo. */
export interface EstadoCompletitud {
  state: "complete" | "partial";
  motivo: string;
}

export function esMotivoDeRecuperacion(motivo: string | null): motivo is MotivoRecuperacion {
  return motivo !== null && (MOTIVOS_RECUPERACION as readonly string[]).includes(motivo);
}

/** Tráfico tras reconectar: el armado observó un mensaje recibido del chat (la ancla superior tiene clave o marca). */
export function tieneTrafico(chat: Pick<DatosCompletitud, "anclaSuperiorKey" | "anclaSuperiorTs">): boolean {
  return chat.anclaSuperiorKey !== null || chat.anclaSuperiorTs !== null;
}

/** Hay un hueco detectado y no recuperado: partial con un motivo de la lista cerrada, salvo la marca sin tráfico. */
export function hayHuecoRegistrado(chat: Pick<DatosCompletitud, "state" | "motivo" | "anclaSuperiorTs">): boolean {
  if (chat.state !== "partial" || !esMotivoDeRecuperacion(chat.motivo)) return false;
  return !(chat.motivo === "sin_ancla_superior" && chat.anclaSuperiorTs === null);
}

/** Hay un hueco detectado por la regla (R5): WhatsApp conoce actividad del chat posterior al último mensaje conocido. */
export function hayHuecoDetectado(chat: Pick<DatosCompletitud, "waConversationTs" | "newestTs">): boolean {
  return evaluarHuecos({ waConversationTs: chat.waConversationTs ?? null, newestTs: chat.newestTs ?? null }).veredicto === "hueco";
}

/**
 * Estado que da la completitud a un chat cuyo tramo reciente no tiene huecos nuevos que recuperar (silencioso, o ya
 * recuperado). Devuelve null si el estado se conserva: el backfill antiguo no está completo, o hay un hueco registrado.
 * Un hueco detectado (R5) da partial con motivo ventana_sin_recuperar, antes que la incidencia de hora.
 */
export function estadoPorCompletitud(chat: DatosCompletitud, incidenciaHora: boolean): EstadoCompletitud | null {
  if (!chat.completoBackfill) return null;
  if (hayHuecoRegistrado(chat)) return null;
  if (hayHuecoDetectado(chat)) return { state: "partial", motivo: MOTIVO_HUECO_SIN_RECUPERAR };
  if (incidenciaHora) return { state: "partial", motivo: "hora_invalida" };
  return { state: "complete", motivo: "completo_segun_whatsapp" };
}

/**
 * Recálculo único de la base (D120): el estado que corresponde a un chat, a partir de completo_backfill y de los huecos
 * registrados. Sin completo_backfill, el estado se conserva, salvo la marca de armado sin tráfico (D119): sin tráfico no hay
 * hueco, y el chat vuelve a sin_ancla_valida, el motivo que tenían 293 de los 296 chats no completos antes de U4.
 * Es idempotente: aplicarla dos veces da el mismo resultado.
 */
export function decidirRecalculoCompletitud(chat: DatosCompletitud, incidenciaHora: boolean): EstadoChat {
  const porCompletitud = estadoPorCompletitud(chat, incidenciaHora);
  if (porCompletitud) return porCompletitud;
  const marcaSinTrafico = chat.state === "partial" && chat.motivo === "sin_ancla_superior" && chat.anclaSuperiorTs === null;
  if (!chat.completoBackfill && marcaSinTrafico) return { state: "partial", motivo: "sin_ancla_valida" };
  return { state: chat.state, motivo: chat.motivo };
}
