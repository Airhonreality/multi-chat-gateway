import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TranscriptionError, type Transcriber } from "./service";
import { describeError, sanitizeDetail } from "./policy";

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
  /** Variables extra para el proceso (p. ej. WHISPERX_BIN con la ruta del motor). */
  env?: Record<string, string>;
  /** Inyectable en pruebas. */
  execFile?: ExecFileLike;
}

export type ExecFileLike = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number; windowsHide: boolean; env?: Record<string, string> },
) => Promise<{ stdout: string }>;

const defaultExecFile: ExecFileLike = (file, args, options) =>
  new Promise((resolve, reject) => {
    // Sin env extra el proceso hereda el entorno actual (undefined); con él, se suma al del proceso.
    const env = options.env ? { ...process.env, ...options.env } : undefined;
    const execOptions = { encoding: "utf8" as const, timeout: options.timeout, maxBuffer: options.maxBuffer, windowsHide: options.windowsHide, env };
    execFile(file, args, execOptions, (error, stdout, stderr) => {
      if (error) {
        const killed = (error as { killed?: boolean }).killed === true;
        const code = (error as { code?: unknown }).code;
        // stdout trae el envelope del CLI y stderr el motivo real (traceback o mensaje de whisperx).
        // Con código numérico basta "exit N"; sin él (ENOENT al arrancar) el mensaje de Node dice por qué.
        const message = killed ? "timeout" : typeof code === "number" ? `exit ${code}` : (error as Error).message;
        reject(
          Object.assign(new Error(message), {
            killed,
            code,
            stdout: typeof stdout === "string" ? stdout : "",
            stderr: typeof stderr === "string" ? stderr : "",
          }),
        );
        return;
      }
      resolve({ stdout: String(stdout) });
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

function withDetail(base: string, detail: string | undefined): string {
  return detail ? `${base}: ${detail}` : base;
}

/**
 * Línea de error más útil de la salida de error del CLI: la última que menciona un fallo, o la
 * última línea si ninguna lo menciona. Ya viene sin rutas.
 */
function stderrDetail(stderr: unknown): string | undefined {
  if (typeof stderr !== "string") return undefined;
  const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length === 0) return undefined;
  const relevant = [...lines].reverse().find((line) => /error|exception|falt|fail|no se pudo|no existe/i.test(line));
  return sanitizeDetail(relevant ?? lines[lines.length - 1]!);
}

/**
 * Envelope que imprime el CLI en stdout: { status, transcript, exit_code, error }. `stderrReason` es
 * el motivo de stderr, que se añade cuando el envelope no basta para explicar el fallo.
 */
export function parseEnvelope(stdout: string, stderrReason?: string): { text: string } {
  let envelope: unknown;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    throw new TranscriptionError(withDetail("salida del motor no válida", stderrReason));
  }
  const { status, transcript, exit_code: exitCode, error } = (envelope ?? {}) as {
    status?: unknown;
    transcript?: unknown;
    exit_code?: unknown;
    error?: unknown;
  };
  // El CLI marca status "ok" aunque el motor haya fallado: el código de salida manda.
  if (typeof exitCode === "number" && exitCode !== 0) {
    throw new TranscriptionError(withDetail(`motor de transcripción terminó con código ${exitCode}`, stderrReason));
  }
  if (status !== "ok") {
    const engineError = typeof error === "string" && error.trim() !== "" ? sanitizeDetail(error) : undefined;
    throw new TranscriptionError(engineError ?? withDetail("el motor reportó error", stderrReason));
  }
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
          // Sin esto el CLI borra la caché de modelos al terminar cada nota y lo vuelve a descargar.
          "--keep-cache",
          "--output", dir,
        ];
        let stdout: string;
        try {
          ({ stdout } = await run(options.python, args, {
            timeout: options.timeoutMs,
            maxBuffer: 8 * 1024 * 1024,
            windowsHide: true,
            ...(options.env ? { env: options.env } : {}),
          }));
        } catch (error) {
          const failure = error as { killed?: unknown; code?: unknown; stdout?: unknown; stderr?: unknown };
          if (failure.killed === true) throw new TranscriptionError("tiempo agotado");
          // El CLI imprime un envelope (con el motivo) en stdout incluso cuando sale con código distinto de 0.
          const reason = stderrDetail(failure.stderr);
          const partial = typeof failure.stdout === "string" ? failure.stdout : "";
          if (partial.trim() !== "") return parseEnvelope(partial, reason);
          const label = `código ${String(failure.code ?? "desconocido")}`;
          // Sin código numérico (p. ej. ENOENT al arrancar el intérprete) el mensaje de Node es el motivo.
          const detail = reason ?? (typeof failure.code === "number" ? undefined : describeError(error));
          throw new TranscriptionError(withDetail(`motor de transcripción falló (${label})`, detail));
        }
        return parseEnvelope(stdout);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
