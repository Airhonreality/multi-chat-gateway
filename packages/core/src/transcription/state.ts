import { VoiceNoteTranscription, type HistoryContent } from "@agency/contracts";

/* Lectura y escritura del estado de transcripción dentro de `content.media` (jsonb del mensaje). */

type Dict = Record<string, unknown>;

function asDict(value: unknown): Dict {
  return value && typeof value === "object" ? (value as Dict) : {};
}

/** Estado guardado en el contenido del mensaje, o null si nunca se intentó. Datos corruptos = null. */
export function readTranscription(content: unknown): VoiceNoteTranscription | null {
  const raw = asDict(asDict(content).media).transcription;
  if (raw === undefined || raw === null) return null;
  const parsed = VoiceNoteTranscription.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Texto para el campo "transcripcion" de la exportación. Nunca se inventa: pendiente y fallida se dicen. */
export function transcriptionForExport(content: unknown): string {
  const media = asDict(asDict(content).media);
  const state = readTranscription(content);
  if (state?.status === "transcrita") {
    const text = (state.text ?? "").trim();
    return text === "" ? "[sin voz reconocible]" : text;
  }
  if (state?.status === "fallida") return "[transcripción fallida]";
  if (typeof media.objectKey !== "string" && typeof media.unavailableReason === "string") return "[audio no disponible]";
  return "[transcripción pendiente]";
}

/**
 * Al editar un medio, el contenido nuevo reemplaza al guardado. Si es el mismo audio (misma clave
 * de objeto), la transcripción ya hecha se conserva para no repetir el trabajo.
 */
export function carryTranscription(incoming: HistoryContent, stored: unknown): HistoryContent {
  if (incoming.type !== "media") return incoming;
  const storedMedia = asDict(asDict(stored).media);
  const state = readTranscription(stored);
  if (!state || typeof storedMedia.objectKey !== "string" || storedMedia.objectKey !== incoming.media.objectKey) {
    return incoming;
  }
  return { type: "media", media: { ...incoming.media, transcription: state } };
}
