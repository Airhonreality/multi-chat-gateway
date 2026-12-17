import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import {
  createLocalWhisperxTranscriber,
  WHISPERX_PYTHON_REL,
  WHISPERX_SCRIPT_REL,
  type ExecFileLike,
} from "../src/transcription";

const REPO = "/srv/proyecto";

function fakeExec(stdout: string) {
  const calls: Array<{ file: string; args: string[] }> = [];
  const run: ExecFileLike = async (file, args) => {
    calls.push({ file, args });
    return { stdout };
  };
  return { run, calls };
}

describe("createLocalWhisperxTranscriber", () => {
  it("resuelve el intérprete y el script desde la raíz del proyecto, no desde el cwd", async () => {
    const { run, calls } = fakeExec(JSON.stringify({ status: "ok", transcript: "hola" }));
    const transcriber = createLocalWhisperxTranscriber({ repoRoot: REPO, execFile: run });

    await transcriber.transcribe({ bytes: new Uint8Array([1, 2, 3]), mimeType: "audio/ogg; codecs=opus" });

    expect(calls[0]!.file).toBe(resolve(REPO, "scripts/transcription/.venv/bin/python"));
    expect(calls[0]!.args[0]).toBe(resolve(REPO, "scripts/transcription/whisperx_transcriber_cli.py"));
  });

  it("usa las rutas por defecto exportadas y el modelo whisperx:small en español", () => {
    expect(WHISPERX_PYTHON_REL).toBe("scripts/transcription/.venv/bin/python");
    expect(WHISPERX_SCRIPT_REL).toBe("scripts/transcription/whisperx_transcriber_cli.py");
    const transcriber = createLocalWhisperxTranscriber({ repoRoot: REPO });
    expect(transcriber.model).toBe("whisperx:small");
  });

  it("acepta rutas relativas personalizadas y un modelo distinto", async () => {
    const { run, calls } = fakeExec(JSON.stringify({ status: "ok", transcript: "x" }));
    const transcriber = createLocalWhisperxTranscriber({
      repoRoot: REPO,
      pythonRel: "otro/python",
      scriptRel: "otro/cli.py",
      model: "tiny",
      language: "en",
      execFile: run,
    });

    expect(transcriber.model).toBe("whisperx:tiny");
    await transcriber.transcribe({ bytes: new Uint8Array([1]), mimeType: "audio/mpeg" });

    expect(calls[0]!.file).toBe(resolve(REPO, "otro/python"));
    expect(calls[0]!.args).toContain(resolve(REPO, "otro/cli.py"));
    expect(calls[0]!.args[calls[0]!.args.indexOf("--language") + 1]).toBe("en");
    expect(calls[0]!.args[calls[0]!.args.indexOf("--model") + 1]).toBe("tiny");
  });

  it("devuelve el texto del envelope del CLI", async () => {
    const { run } = fakeExec(JSON.stringify({ status: "ok", transcript: "Hola, esta es una prueba" }));
    const transcriber = createLocalWhisperxTranscriber({ repoRoot: REPO, execFile: run });
    await expect(transcriber.transcribe({ bytes: new Uint8Array([1]), mimeType: "audio/ogg" })).resolves.toEqual({
      text: "Hola, esta es una prueba",
    });
  });
});
