/**
 * Separadores de día para la conversación. Lógica pura: los mensajes se ordenan por fecha (el historial
 * puede llegar desordenado) y un separador se inserta antes del primer mensaje de cada día (según `timeZone`).
 * Cada clave de separador aparece una sola vez: React exige claves únicas.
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
  const emitted = new Set<string>();
  let currentDay: string | null = null;
  const sorted = sortKeepingUndated(items);
  for (const message of sorted) {
    const at = message.occurredAt ? new Date(message.occurredAt) : null;
    if (at && !Number.isNaN(at.getTime())) {
      const dayKey = dayKeyOf(at, timeZone);
      if (dayKey !== currentDay && !emitted.has(dayKey)) {
        timeline.push({ kind: "separator", key: `day-${dayKey}`, dayKey, at });
        emitted.add(dayKey);
      }
      currentDay = dayKey;
    }
    timeline.push({ kind: "message", key: message.id, message });
  }
  return timeline;

}

/** Ordena por fecha solo los mensajes con fecha válida; los demás se quedan en su posición. */
function sortKeepingUndated<T extends DayGroupable>(items: readonly T[]): T[] {
  const time = (m: T): number | null => {
    if (!m.occurredAt) return null;
    const t = new Date(m.occurredAt).getTime();
    return Number.isNaN(t) ? null : t;
  };
  const dated = items.filter((m) => time(m) !== null).sort((x, y) => (time(x) ?? 0) - (time(y) ?? 0));
  let next = 0;
  return items.map((m) => (time(m) === null ? m : dated[next++]));
}

/**
 * Hora HH:MM en la zona del entorno (en el navegador, la del usuario). Sin `timeZone` no se fija
 * ninguna zona: horas y separadores de día usan la misma.
 */
export function horaLocal(at: Date | string, timeZone?: string): string {
  const date = typeof at === "string" ? new Date(at) : at;
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit", timeZone }).format(date);
}

/** Encabezado de un separador: "Hoy" si es el día actual; si no, fecha larga en español. */
export function dayHeading(at: Date, now: Date, todayLabel: string, timeZone?: string): string {
  if (dayKeyOf(at, timeZone) === dayKeyOf(now, timeZone)) return todayLabel;
  return new Intl.DateTimeFormat("es-ES", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  }).format(at);
}
