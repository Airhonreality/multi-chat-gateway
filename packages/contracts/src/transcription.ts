import { z } from "zod";

/**
 * Transcripción de una nota de voz (docs/ux-review/diseno-transcripcion-notas-voz-2026-12-15.md).
 * Vive dentro de `content.media.transcription` del mensaje (jsonb): sin tabla nueva ni migración.
 * Ausente = pendiente nunca intentado. `pendiente` con `nextAttemptAt` = esperando reintento.
 * `fallida` = reintentos agotados (estado terminal).
 */
export const VoiceNoteTranscriptionStatus = z.enum(["pendiente", "transcrita", "fallida"]);
export type VoiceNoteTranscriptionStatus = z.infer<typeof VoiceNoteTranscriptionStatus>;

export const VoiceNoteTranscription = z.object({
  status: VoiceNoteTranscriptionStatus,
  /** Texto transcrito. Solo cuando status = transcrita. */
  text: z.string().nullable(),
  /** Modelo que produjo el texto (p. ej. "whisperx:small"). */
  model: z.string().nullable(),
  /** Intentos realizados (el primero incluido). */
  attempts: z.number().int().nonnegative(),
  /** Último error, corto y sin datos personales. */
  lastError: z.string().nullable(),
  /** Próximo intento (ISO) cuando status = pendiente tras un fallo. */
  nextAttemptAt: z.string().nullable(),
  transcribedAt: z.string().nullable(),
});
export type VoiceNoteTranscription = z.infer<typeof VoiceNoteTranscription>;
