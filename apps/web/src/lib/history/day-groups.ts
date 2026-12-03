/**
 * Separadores de día para la conversación. Lógica pura: los mensajes llegan en orden cronológico y
 * un separador se inserta antes del primer mensaje de cada día (según `timeZone`).
 */

export interface DayGroupable {
  id: string;
  /** Instante ISO del mensaje. Sin fecha no se inserta separador y no cambia el día actual. */
  occurredAt?: string | null;
}

export type TimelineItem<T extends DayGroupable> =
  | { kind: "separator"; key: string; dayKey: string; at: Date }
  | { kind: "message"; key: string; message: T };

/** Clave de día `YYYY-MM-DD` en la zona indicada (por defecto, la del entorno). */
export function dayKeyOf(date: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(date);
}

export function timelineWithDaySeparators<T extends DayGroupable>(
  items: readonly T[],
  timeZone?: string,
): TimelineItem<T>[] {
  const timeline: TimelineItem<T>[] = [];
  let currentDay: string | null = null;
  for (const message of items) {
    if (message.occurredAt) {
      const at = new Date(message.occurredAt);
      if (!Number.isNaN(at.getTime())) {
        const dayKey = dayKeyOf(at, timeZone);
        if (dayKey !== currentDay) {
          timeline.push({ kind: "separator", key: `day-${dayKey}`, dayKey, at });
          currentDay = dayKey;
        }
      }
    }
    timeline.push({ kind: "message", key: message.id, message });
  }
  return timeline;
}

/** Zona de visualización de la bandeja (la misma que las horas de los mensajes). */
export const DISPLAY_TIME_ZONE = "Europe/Madrid";

/** Encabezado de un separador: "Hoy" si es el día actual; si no, fecha larga en español. */
export function dayHeading(at: Date, now: Date, todayLabel: string, timeZone: string = DISPLAY_TIME_ZONE): string {
  if (dayKeyOf(at, timeZone) === dayKeyOf(now, timeZone)) return todayLabel;
  return new Intl.DateTimeFormat("es-ES", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  }).format(at);
}
