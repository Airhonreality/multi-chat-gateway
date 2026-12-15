import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TranscriptionError, type Transcriber } from "./service";

/**
 * Adaptador del transcriptor local (caja de herramientas whisperx_transcriber). Llama al CLI con su
 * propio intérprete y con argumentos separados: sin shell, así que ningún dato del mensaje se
 * interpreta como comando. El audio se escribe en un directorio temporal propio que se borra al final.
 */
export interface WhisperxCliOptions {
  /** Intérprete del entorno del CLI (su .venv/bin/python). */
  python: string;
  /** whisperx_transcriber_cli.py */
  script: string;
  model: string;
  language: string;
  /** Tiempo máximo por nota. */
  timeoutMs: number;
  /** Raíz para los directorios temporales (por defecto el del sistema). */
  tmpRoot?: string;
  /** Inyectable en pruebas. */
  execFile?: ExecFileLike;
}

export type ExecFileLike = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number; windowsHide: boolean },
) => Promise<{ stdout: string }>;

const defaultExecFile: ExecFileLike = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { ...options, encoding: "utf8" }, (error, stdout) => {
      if (error) {
        const killed = (error as { killed?: boolean }).killed === true;
        const code = (error as { code?: unknown }).code;
        const fromCli = typeof stdout === "string" ? stdout : "";
        reject(Object.assign(new Error(killed ? "timeout" : `exit ${String(code)}`), { killed, stdout: fromCli }));
        return;
      }
      resolve({ stdout });
    });
  });

const EXTENSIONS: Array<[RegExp, string]> = [
  [/ogg|opus/i, ".ogg"],
  [/mpeg|mp3/i, ".mp3"],
  [/mp4|m4a|aac/i, ".m4a"],
  [/wav/i, ".wav"],
];

export function extensionFor(mimeType: string): string {
  return EXTENSIONS.find(([re]) => re.test(mimeType))?.[1] ?? ".bin";
}

/** Envelope que imprime el CLI en stdout: { status, transcript, ... }. */
export function parseEnvelope(stdout: string): { text: string } {
  let envelope: unknown;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    throw new TranscriptionError("salida del motor no válida");
  }
  const { status, transcript } = (envelope ?? {}) as { status?: unknown; transcript?: unknown };
  if (status !== "ok") throw new TranscriptionError("el motor reportó error");
  if (typeof transcript !== "string") throw new TranscriptionError("respuesta del motor sin texto");
  return { text: transcript };
}

export function createWhisperxCliTranscriber(options: WhisperxCliOptions): Transcriber {
  const run = options.execFile ?? defaultExecFile;
  return {
    model: `whisperx:${options.model}`,
    async transcribe({ bytes, mimeType }) {
      const dir = await mkdtemp(join(options.tmpRoot ?? tmpdir(), "nota-voz-"));
      try {
        const audioPath = join(dir, `nota${extensionFor(mimeType)}`);
        await writeFile(audioPath, bytes, { mode: 0o600 });
        const args = [
          options.script,
          "--audio", audioPath,
          "--language", options.language,
          "--model", options.model,
          "--no-align",
          "--output", dir,
        ];
        let stdout: string;
        try {
          ({ stdout } = await run(options.python, args, {
            timeout: options.timeoutMs,
            maxBuffer: 8 * 1024 * 1024,
            windowsHide: true,
          }));
        } catch (error) {
          const killed = (error as { killed?: boolean }).killed === true;
          if (killed) throw new TranscriptionError("tiempo agotado");
          // El CLI imprime un envelope de error en stdout incluso cuando sale con código distinto de 0.
          const partial = (error as { stdout?: unknown }).stdout;
          if (typeof partial === "string" && partial.trim() !== "") return parseEnvelope(partial);
          throw new TranscriptionError(`motor de transcripción falló (${(error as Error).message})`);
        }
        return parseEnvelope(stdout);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
