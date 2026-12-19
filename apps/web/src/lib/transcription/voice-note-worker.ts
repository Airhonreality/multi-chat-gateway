import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createWhisperxCliTranscriber,
  startTranscriptionWorker,
  type TranscriptionWorker,
  type VoiceNoteAudioReader,
  type WhisperxCliOptions,
} from "@agency/core";
import type { LiveContainer } from "@agency/db";
import { logger } from "@/lib/log/logger";

/**
 * Arranque del trabajador de transcripción de notas de voz (historial y tiempo real).
 *
 * Activación: `VOICE_TRANSCRIPTION=whisperx`. Sin esa variable queda desactivada y el log lo dice.
 * Rutas: `WHISPERX_PYTHON` (intérprete del entorno del CLI) y `WHISPERX_CLI` (whisperx_transcriber_cli.py).
 * Si no se definen, se usa la instalación por defecto de la caja de herramientas:
 *   ~/Agentic_Toolbox/whisperx_transcriber/.venv/bin/python
 *   ~/Agentic_Toolbox/whisperx_transcriber/whisperx_transcriber_cli.py
 * Si una ruta no existe, la transcripción queda desactivada y el log nombra la variable que falta.
 * Opcionales: `WHISPERX_BIN` (binario whisperx; por defecto ~/.local/bin/whisperx si existe, si no PATH),
 * `WHISPERX_MODEL` (small), `WHISPERX_LANGUAGE` (es), `WHISPERX_TIMEOUT_MS` (600000),
 * `VOICE_TRANSCRIPTION_INTERVAL_MS` (60000).
 */
export interface VoiceNoteWorkerEnvKeys {
  VOICE_TRANSCRIPTION?: string;
  WHISPERX_PYTHON?: string;
  WHISPERX_CLI?: string;
  WHISPERX_BIN?: string;
  WHISPERX_MODEL?: string;
  WHISPERX_LANGUAGE?: string;
  WHISPERX_TIMEOUT_MS?: string;
  VOICE_TRANSCRIPTION_INTERVAL_MS?: string;
}

/** Clave del trabajador en globalThis: sobrevive a las recargas en desarrollo (un solo bucle por proceso). */
export const GLOBAL_KEY = "__agencyVoiceNoteWorker";

const DEFAULT_TIMEOUT_MS = 600_000;
const DEFAULT_INTERVAL_MS = 60_000;

/** Qué mirar en disco para resolver las rutas por defecto (inyectable en pruebas). */
export interface WhisperxProbe {
  home: string;
  exists: (path: string) => boolean;
}

export type VoiceNoteWorkerSetup =
  | { enabled: false; reason: string }
  | { enabled: true; transcriber: WhisperxCliOptions; intervalMs: number };

function trimmed(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}

function positiveNumber(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Decide si la transcripción se activa y con qué configuración. Función pura: no arranca nada.
 * Sin VOICE_TRANSCRIPTION=whisperx queda desactivada; con ella, las rutas explícitas mandan sobre
 * las de la instalación por defecto, y cualquier ruta que falte la desactiva con un motivo concreto.
 */
export function resolveVoiceNoteWorkerConfig(
  env: Record<string, string | undefined>,
  probe: WhisperxProbe,
): VoiceNoteWorkerSetup {
  const mode = trimmed(env.VOICE_TRANSCRIPTION);
  if (mode === undefined) {
    return { enabled: false, reason: "VOICE_TRANSCRIPTION sin definir: transcripción de notas de voz desactivada" };
  }
  if (mode !== "whisperx") {
    return { enabled: false, reason: `VOICE_TRANSCRIPTION=${mode} no es un motor conocido (solo whisperx): desactivada` };
  }

  const toolbox = join(probe.home, "Agentic_Toolbox", "whisperx_transcriber");
  const python = trimmed(env.WHISPERX_PYTHON) ?? join(toolbox, ".venv", "bin", "python");
  const script = trimmed(env.WHISPERX_CLI) ?? join(toolbox, "whisperx_transcriber_cli.py");
  if (!probe.exists(python)) {
    return { enabled: false, reason: `no existe el intérprete del CLI: ${python} (WHISPERX_PYTHON)` };
  }
  if (!probe.exists(script)) {
    return { enabled: false, reason: `no existe el CLI de whisperx: ${script} (WHISPERX_CLI)` };
  }

  // Un binario explícito debe existir. El por defecto se usa solo si está; si no, el CLI lo busca en PATH.
  const explicitBin = trimmed(env.WHISPERX_BIN);
  const defaultBin = join(probe.home, ".local", "bin", "whisperx");
  let bin: string | undefined;
  if (explicitBin !== undefined) {
    if (!probe.exists(explicitBin)) {
      return { enabled: false, reason: `no existe el binario whisperx: ${explicitBin} (WHISPERX_BIN)` };
    }
    bin = explicitBin;
  } else if (probe.exists(defaultBin)) {
    bin = defaultBin;
  }

  return {
    enabled: true,
    transcriber: {
      python,
      script,
      model: trimmed(env.WHISPERX_MODEL) ?? "small",
      language: trimmed(env.WHISPERX_LANGUAGE) ?? "es",
      timeoutMs: positiveNumber(env.WHISPERX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
      ...(bin ? { env: { WHISPERX_BIN: bin } } : {}),
    },
    intervalMs: positiveNumber(env.VOICE_TRANSCRIPTION_INTERVAL_MS, DEFAULT_INTERVAL_MS),
  };
}

export function startVoiceNoteWorkerFromEnv(
  container: LiveContainer,
  storage: VoiceNoteAudioReader,
  env: Record<string, string | undefined>,
  probe: WhisperxProbe = { home: homedir(), exists: existsSync },
): TranscriptionWorker | null {
  const registry = globalThis as unknown as Record<string, TranscriptionWorker | undefined>;
  if (registry[GLOBAL_KEY]) return registry[GLOBAL_KEY]!;

  const setup = resolveVoiceNoteWorkerConfig(env, probe);
  if (!setup.enabled) {
    // Desactivada o mal configurada: se dice en el log, nunca en silencio.
    if (trimmed(env.VOICE_TRANSCRIPTION) === "whisperx") {
      logger.warn("transcription.disabled", { reason: setup.reason });
    } else {
      logger.info("transcription.disabled", { reason: setup.reason });
    }
    return null;
  }

  const transcriber = createWhisperxCliTranscriber(setup.transcriber);
  const worker = startTranscriptionWorker({
    deps: { transcriber, audio: storage, queue: container.voiceNotes, clock: container.clock },
    intervalMs: setup.intervalMs,
    onError: (error) =>
      logger.error("transcription.tick_failed", { message: error instanceof Error ? error.message : String(error) }),
  });
  registry[GLOBAL_KEY] = worker;
  logger.info("transcription.enabled", { model: transcriber.model });
  return worker;
}
