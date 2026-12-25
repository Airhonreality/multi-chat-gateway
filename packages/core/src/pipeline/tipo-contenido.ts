import type { HistoryMediaKind, InboundEventV1, MediaKind } from "@agency/contracts";

/**
 * Vocabulario único del tipo de contenido guardado (messages.content_type) para el tiempo real y el historial.
 *
 * Un medio se guarda con el tipo de su medio: "image", "audio", "video" o "document". Nunca con el tipo del
 * contenido de transporte ("media"): así una imagen tiene el mismo tipo llegue por donde llegue. Un sticker se guarda
 * como imagen (plan §4 del historial).
 */
export type TipoMedioGuardado = MediaKind;

export function tipoDeMedio(kind: MediaKind | HistoryMediaKind): TipoMedioGuardado {
  return kind === "sticker" ? "image" : kind;
}

/** Tipo de contenido guardado de un evento en vivo (InboundEventV1). */
export function tipoDeContenidoVivo(content: InboundEventV1["content"]): string {
  return content.type === "media" ? tipoDeMedio(content.kind) : content.type;
}
