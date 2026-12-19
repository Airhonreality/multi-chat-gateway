import type { VoiceNoteTranscription } from "@agency/contracts";

/**
 * Política de reintentos de la transcripción de notas de voz. Funciones puras: el instante lo pone
 * el llamador con su Clock, así que las pruebas son deterministas.
 *
 * Un intento inicial más tres reintentos. Las esperas tras cada fallo son 1, 5 y 30 minutos.
 * Tras el último fallo el estado pasa a `fallida` (terminal).
 */
export const TRANSCRIPTION_RETRY_DELAYS_MS = [1 * 60_000, 5 * 60_000, 30 * 60_000] as const;

/** Reintentos tras el primer intento. */
export const TRANSCRIPTION_MAX_RETRIES = TRANSCRIPTION_RETRY_DELAYS_MS.length;

const MAX_ERROR_LENGTH = 200;

/** Rutas absolutas del servidor (POSIX, ~/ o unidad Windows) que no deben quedar guardadas. */
const ABSOLUTE_PATH = /(^|[\s'"(=])(?:\/|~\/|[A-Za-z]:\\)[^\s'"]*/g;

/** Texto de una línea sin rutas del servidor. Sirve para motivos de error, no para datos del usuario. */
export function sanitizeDetail(text: string): string {
  return text.replace(/\s+/g, " ").replace(ABSOLUTE_PATH, "$1<ruta>").trim();
}

/** Error corto y sin datos personales para guardar en el mensaje. */
export function shortError(message: string): string {
  const oneLine = sanitizeDetail(message);
  return oneLine.length > MAX_ERROR_LENGTH ? `${oneLine.slice(0, MAX_ERROR_LENGTH - 1)}…` : oneLine;
}

/**
 * Motivo real de un error cualquiera: su mensaje y, si no aparece ya en él, su código (p. ej.
 * "EACCES: permiso denegado"). Nunca un texto genérico que oculte la causa.
 */
export function describeError(error: unknown): string {
  return sanitizeDetail(rawMotive(error));
}

function rawMotive(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const codeText = typeof code === "string" || typeof code === "number" ? String(code) : null;
    const message = error.message.trim();
    if (message === "") return codeText ?? "error sin mensaje";
    return codeText && !message.includes(codeText) ? `${codeText}: ${message}` : message;
  }
  if (typeof error === "string" && error.trim() !== "") return error;
  return "error sin mensaje";
}

/** Estado tras un intento exitoso. */
export function transcribedState(
  previous: VoiceNoteTranscription | null,
  text: string,
  model: string,
  now: Date,
): VoiceNoteTranscription {
  return {
    status: "transcrita",
    text,
    model,
    attempts: (previous?.attempts ?? 0) + 1,
    lastError: null,
    nextAttemptAt: null,
    transcribedAt: now.toISOString(),
  };
}

/**
 * Estado tras un intento fallido: `pendiente` con la hora del siguiente intento mientras queden
 * reintentos; `fallida` (terminal) cuando se agotan.
 */
export function failedState(
  previous: VoiceNoteTranscription | null,
  error: string,
  model: string | null,
  now: Date,
): VoiceNoteTranscription {
  const attempts = (previous?.attempts ?? 0) + 1;
  const retriesDone = attempts - 1;
  const base = {
    text: null,
    model,
    attempts,
    lastError: shortError(error),
    transcribedAt: null,
  };
  if (retriesDone < TRANSCRIPTION_MAX_RETRIES) {
    const delay = TRANSCRIPTION_RETRY_DELAYS_MS[retriesDone]!;
    return { ...base, status: "pendiente", nextAttemptAt: new Date(now.getTime() + delay).toISOString() };
  }
  return { ...base, status: "fallida", nextAttemptAt: null };
}

/** ¿Toca intentar ahora? Sin estado (nunca intentado) o pendiente con reintento vencido. */
export function isDue(state: VoiceNoteTranscription | null, now: Date): boolean {
  if (state === null) return true;
  if (state.status !== "pendiente") return false;
  return state.nextAttemptAt === null || new Date(state.nextAttemptAt).getTime() <= now.getTime();
}
