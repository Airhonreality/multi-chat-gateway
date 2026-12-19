/**
 * Filtros de segmento de la lista de conversaciones (CG-25). Funciones puras: sin React ni I/O.
 * Solo usan datos que ya existen en el modelo: `unreadCount` (mensajes del contacto sin leer)
 * y `contactSegment` (segmento de bandeja del contacto, p. ej. "in_progress").
 */

export const INBOX_SEGMENTS = ["all", "unanswered", "in_progress"] as const;
export type InboxSegment = (typeof INBOX_SEGMENTS)[number];

export interface SegmentableConversation {
  unreadCount: number;
  contactSegment: string;
}

export function matchesSegment(conversation: SegmentableConversation, segment: InboxSegment): boolean {
  switch (segment) {
    case "all":
      return true;
    case "unanswered":
      return conversation.unreadCount > 0;
    case "in_progress":
      return conversation.contactSegment === "in_progress";
  }
}

export function filterBySegment<T extends SegmentableConversation>(items: readonly T[], segment: InboxSegment): T[] {
  return segment === "all" ? [...items] : items.filter((item) => matchesSegment(item, segment));
}

/** Recuento por chip. Se calcula sobre la lista ya filtrada por búsqueda. */
export function countBySegment(items: readonly SegmentableConversation[]): Record<InboxSegment, number> {
  const counts: Record<InboxSegment, number> = { all: items.length, unanswered: 0, in_progress: 0 };
  for (const item of items) {
    if (matchesSegment(item, "unanswered")) counts.unanswered += 1;
    if (matchesSegment(item, "in_progress")) counts.in_progress += 1;
  }
  return counts;
}
