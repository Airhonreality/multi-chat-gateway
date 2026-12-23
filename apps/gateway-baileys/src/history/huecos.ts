/**
 * Detección de huecos del historial de un chat (R5, D129).
 *
 * Regla: un hueco existe cuando WhatsApp conoce actividad del chat (conversationTimestamp, en segundos) posterior en más de
 * TOLERANCIA_HUECO_SEGUNDOS al mensaje más reciente que el gateway tiene de ese chat (newest_ts, en segundos). Entre los dos
 * hay mensajes que el gateway no tiene. Sin datos para comparar, no hay hueco que demostrar: el chat queda "no verificable"
 * con un motivo de la lista cerrada, y su estado no cambia por eso.
 *
 * Límites de la regla (no verificado con datos reales):
 *   - conversationTimestamp lo fija WhatsApp; si lo cambian también acciones que no son mensajes, puede dar huecos falsos.
 *     La tolerancia absorbe diferencias pequeñas, no cambios grandes de ese tipo.
 *   - newest_ts solo sube con mensajes que el gateway ingiere (historial, tiempo real y propios en vivo) con marca válida.
 *     Un mensaje sin marca válida (cuarentena de hora, D71) no cuenta como conocido.
 *
 * Funciones puras: las usan completitud.ts (estado del chat), service.ts (revisión al cambiar el dato) y recuperacion.ts.
 */

/** Diferencia máxima (s) entre la actividad de WhatsApp y el último mensaje conocido que no cuenta como hueco. */
export const TOLERANCIA_HUECO_SEGUNDOS = 60;

/** Motivo de un hueco detectado y todavía no recuperado (lista cerrada de R5, junto a MOTIVOS_RECUPERACION). */
export const MOTIVO_HUECO_SIN_RECUPERAR = "ventana_sin_recuperar";

/** Motivos de un chat no verificable (lista cerrada de R5): no hay datos para demostrar ni descartar un hueco. */
export const MOTIVOS_NO_VERIFICABLE = ["sin_ancla", "sin_datos_en_whatsapp"] as const;
export type MotivoNoVerificable = (typeof MOTIVOS_NO_VERIFICABLE)[number];

/** Datos de un chat para la regla. Ambos en segundos, como los entrega WhatsApp y como los guarda el gateway. */
export interface DatosHuecos {
  /** Actividad del chat según WhatsApp (conversationTimestamp). Null si WhatsApp no la ha informado. */
  waConversationTs: number | null;
  /** Mensaje más reciente que el gateway conoce del chat. Null si no conoce ninguno con marca válida. */
  newestTs: number | null;
}

export type VeredictoHuecos =
  | { veredicto: "sin_hueco" }
  | { veredicto: "hueco" }
  | { veredicto: "no_verificable"; motivo: MotivoNoVerificable };

export function evaluarHuecos(datos: DatosHuecos): VeredictoHuecos {
  if (datos.waConversationTs === null) return { veredicto: "no_verificable", motivo: "sin_datos_en_whatsapp" };
  if (datos.newestTs === null) return { veredicto: "no_verificable", motivo: "sin_ancla" };
  if (datos.waConversationTs - datos.newestTs <= TOLERANCIA_HUECO_SEGUNDOS) return { veredicto: "sin_hueco" };
  return { veredicto: "hueco" };
}

/**
 * Motivo que se guarda en el chat cuando la regla no puede verificarlo (null si hay hueco o no hay nada que decir). Solo
 * aplica al historial antiguo completo: un chat con backfill pendiente se verifica cuando termina.
 */
export function verificacionDeHuecos(datos: DatosHuecos & { completoBackfill: boolean }): MotivoNoVerificable | null {
  if (!datos.completoBackfill) return null;
  const veredicto = evaluarHuecos(datos);
  return veredicto.veredicto === "no_verificable" ? veredicto.motivo : null;
}
