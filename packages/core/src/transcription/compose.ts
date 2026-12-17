import { resolve } from "node:path";
import { createWhisperxCliTranscriber, type ExecFileLike, type WhisperxCliOptions } from "./whisperx-cli";
import type { Transcriber } from "./service";

/** Rutas del motor relativas a la raíz del proyecto (por defecto, la caja de herramientas de scripts/transcription). */
export const WHISPERX_PYTHON_REL = "scripts/transcription/.venv/bin/python";
export const WHISPERX_SCRIPT_REL = "scripts/transcription/whisperx_transcriber_cli.py";

export interface LocalWhisperxComposeOptions {
  /** Raíz del repositorio. Las rutas relativas se resuelven desde aquí, no desde el cwd. */
  repoRoot: string;
  /** Intérprete del entorno del CLI, relativo a repoRoot. */
  pythonRel?: string;
  /** Script del CLI, relativo a repoRoot. */
  scriptRel?: string;
  model?: string;
  language?: string;
  timeoutMs?: number;
  tmpRoot?: string;
  execFile?: ExecFileLike;
}

/**
 * Compone el transcriptor local de notas de voz (WhisperX por CLI) con rutas resueltas desde la raíz
 * del proyecto. Es el único punto que conoce dónde viven el intérprete y el script del motor.
 */
export function createLocalWhisperxTranscriber(options: LocalWhisperxComposeOptions): Transcriber {
  const cli: WhisperxCliOptions = {
    python: resolve(options.repoRoot, options.pythonRel ?? WHISPERX_PYTHON_REL),
    script: resolve(options.repoRoot, options.scriptRel ?? WHISPERX_SCRIPT_REL),
    model: options.model ?? "small",
    language: options.language ?? "es",
    timeoutMs: options.timeoutMs ?? 10 * 60 * 1000,
    ...(options.tmpRoot !== undefined ? { tmpRoot: options.tmpRoot } : {}),
    ...(options.execFile !== undefined ? { execFile: options.execFile } : {}),
  };
  return createWhisperxCliTranscriber(cli);
}
