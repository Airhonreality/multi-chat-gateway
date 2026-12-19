import type { VoiceNoteTranscription } from "@agency/contracts";
import type { Clock } from "../ports";
import { describeError, failedState, transcribedState } from "./policy";

/* ------------------------------------------------------------------ */
/*  Puertos de la transcripción de notas de voz                       */
/* ------------------------------------------------------------------ */

/** Motor de transcripción. Lanza `TranscriptionError` (o cualquier error) si no puede transcribir. */
export interface Transcriber {
  /** Identificador del modelo, p. ej. "whisperx:small". */
  readonly model: string;
  transcribe(audio: { bytes: Uint8Array; mimeType: string }): Promise<{ text: string }>;
}

/** Fallo del motor con mensaje ya seguro para guardar (sin rutas ni datos personales). */
export class TranscriptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriptionError";
  }
}

/** Nota de voz candidata: tiene audio guardado y necesita (o espera) transcripción. */
export interface VoiceNoteCandidate {
  organizationId: string;
  messageId: string;
  objectKey: string;
  mimeType: string;
  transcription: VoiceNoteTranscription | null;
}

/** Lectura del audio guardado (MediaStorageAdapter cumple esta forma). */
export interface VoiceNoteAudioReader {
  getBytes(objectKey: string): Promise<Uint8Array>;
}

/** Cola persistente: notas de voz pendientes y escritura del resultado en el mensaje. */
export interface VoiceNoteQueue {
  /**
   * Notas de voz con audio guardado que toca intentar (sin estado, o pendiente con reintento
   * vencido), de cualquier origen (historial o tiempo real), las más antiguas primero.
   */
  findDue(now: Date, limit: number): Promise<VoiceNoteCandidate[]>;
  /** Reemplaza el estado de transcripción del mensaje. Nunca toca el resto del contenido. */
  saveTranscription(organizationId: string, messageId: string, transcription: VoiceNoteTranscription): Promise<void>;
}

export interface TranscriptionDeps {
  transcriber: Transcriber;
  audio: VoiceNoteAudioReader;
  queue: VoiceNoteQueue;
  clock: Clock;
}

export type TranscriptionOutcome = "transcrita" | "pendiente" | "fallida";

/**
 * Transcribe una nota de voz y guarda el resultado. Un fallo cuenta como intento: el estado pasa a
 * `pendiente` (con el instante del siguiente intento) o a `fallida` según la política de reintentos.
 * Nunca lanza por un fallo del motor o del audio; sí lanza si no puede guardar el estado.
 */
export async function transcribeVoiceNote(
  candidate: VoiceNoteCandidate,
  deps: TranscriptionDeps,
): Promise<TranscriptionOutcome> {
  const now = deps.clock.now();
  const model = deps.transcriber.model;
  let state: VoiceNoteTranscription;
  try {
    const bytes = await deps.audio.getBytes(candidate.objectKey);
    const { text } = await deps.transcriber.transcribe({ bytes, mimeType: candidate.mimeType });
    state = transcribedState(candidate.transcription, text.trim(), model, now);
  } catch (error) {
    // El motivo real se conserva (describeError saca el código y quita las rutas); nunca un texto genérico.
    state = failedState(candidate.transcription, describeError(error), model, now);
  }
  await deps.queue.saveTranscription(candidate.organizationId, candidate.messageId, state);
  return state.status;
}
