import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { VoiceNoteTranscription } from "@agency/contracts";
import {
  TRANSCRIPTION_MAX_RETRIES,
  TRANSCRIPTION_RETRY_DELAYS_MS,
  TranscriptionError,
  carryTranscription,
  createWhisperxCliTranscriber,
  failedState,
  isDue,
  readTranscription,
  runTranscriptionTick,
  startTranscriptionWorker,
  transcribeVoiceNote,
  transcribedState,
  transcriptionForExport,
  type Transcriber,
  type TranscriptionDeps,
  type VoiceNoteCandidate,
  type VoiceNoteQueue,
} from "../src";
import type { HistoryContent } from "@agency/contracts";

const ORG = "11111111-1111-4111-8111-111111111111";
const T0 = new Date("2026-12-15T14:00:00.000Z");
const MIN = 60_000;

class MutableClock {
  constructor(public current: Date) {}
  now(): Date {
    return this.current;
  }
}

/** Cola en memoria: guarda estados y devuelve candidatos vencidos como la base. */
class MemQueue implements VoiceNoteQueue {
  items: VoiceNoteCandidate[];
  saves: Array<{ messageId: string; transcription: VoiceNoteTranscription }> = [];
  constructor(items: VoiceNoteCandidate[]) {
    this.items = items;
  }
  async findDue(now: Date, limit: number): Promise<VoiceNoteCandidate[]> {
    return this.items
      .filter((c) => isDue(c.transcription, now))
      .slice(0, limit);
  }
  async saveTranscription(_org: string, messageId: string, transcription: VoiceNoteTranscription): Promise<void> {
    this.saves.push({ messageId, transcription });
    const item = this.items.find((c) => c.messageId === messageId);
    if (item) item.transcription = transcription;
  }
}

function candidate(id: string, over: Partial<VoiceNoteCandidate> = {}): VoiceNoteCandidate {
  return { organizationId: ORG, messageId: id, objectKey: `media/${ORG}/${"a".repeat(64)}`, mimeType: "audio/ogg", transcription: null, ...over };
}

/** Motor falso: devuelve la secuencia de respuestas (texto o error) y cuenta llamadas. */
function fakeTranscriber(script: Array<string | Error>): Transcriber & { calls: number; maxConcurrent: number } {
  let inFlight = 0;
  const t = {
    model: "whisperx:small",
    calls: 0,
    maxConcurrent: 0,
    async transcribe() {
      t.calls += 1;
      inFlight += 1;
      t.maxConcurrent = Math.max(t.maxConcurrent, inFlight);
      try {
        await Promise.resolve();
        const next = script.shift() ?? "texto por defecto";
        if (next instanceof Error) throw next;
        return { text: next };
      } finally {
        inFlight -= 1;
      }
    },
  };
  return t;
}

function depsOf(queue: MemQueue, transcriber: Transcriber, clock: MutableClock, audioOk = true): TranscriptionDeps {
  return {
    queue,
    transcriber,
    clock,
    audio: {
      async getBytes() {
        if (!audioOk) throw new Error("no existe");
        return new Uint8Array([1, 2, 3]);
      },
    },
  };
}

describe("política de reintentos", () => {
  it("tres reintentos con esperas de 1, 5 y 30 minutos; luego fallida", () => {
    expect(TRANSCRIPTION_MAX_RETRIES).toBe(3);
    expect(TRANSCRIPTION_RETRY_DELAYS_MS).toEqual([1 * MIN, 5 * MIN, 30 * MIN]);
    let state: VoiceNoteTranscription | null = null;
    const esperas: Array<number | null> = [];
    for (let i = 0; i < 4; i++) {
      state = failedState(state, "fallo", "whisperx:small", T0);
      esperas.push(state.nextAttemptAt ? new Date(state.nextAttemptAt).getTime() - T0.getTime() : null);
    }
    expect(esperas).toEqual([1 * MIN, 5 * MIN, 30 * MIN, null]);
    expect(state!.status).toBe("fallida");
    expect(state!.attempts).toBe(4);
  });

  it("un intento exitoso deja transcrita con texto y hora", () => {
    const s = transcribedState(null, "hola", "whisperx:small", T0);
    expect(s).toMatchObject({ status: "transcrita", text: "hola", attempts: 1, lastError: null, transcribedAt: T0.toISOString() });
  });

  it("isDue: sin estado o pendiente vencido sí; pendiente futuro, transcrita o fallida no", () => {
    const later = new Date(T0.getTime() + 2 * MIN);
    const pendiente = failedState(null, "x", null, T0);
    expect(isDue(null, T0)).toBe(true);
    expect(isDue(pendiente, T0)).toBe(false);
    expect(isDue(pendiente, later)).toBe(true);
    expect(isDue(transcribedState(null, "a", "m", T0), later)).toBe(false);
    expect(isDue(failedState(failedState(failedState(failedState(null, "x", null, T0), "x", null, T0), "x", null, T0), "x", null, T0), later)).toBe(false);
  });

  it("el mensaje de error se acorta y va en una línea", () => {
    const s = failedState(null, "línea 1\n\n" + "x".repeat(500), null, T0);
    expect(s.lastError!.length).toBeLessThanOrEqual(200);
    expect(s.lastError).not.toContain("\n");
  });
});

describe("transcribeVoiceNote (servicio)", () => {
  it("transcribe, guarda el texto y marca transcrita", async () => {
    const queue = new MemQueue([candidate("m1")]);
    const clock = new MutableClock(T0);
    const outcome = await transcribeVoiceNote(queue.items[0]!, depsOf(queue, fakeTranscriber(["  quiero dos cajas  "]), clock));
    expect(outcome).toBe("transcrita");
    expect(queue.saves[0]!.transcription).toMatchObject({ status: "transcrita", text: "quiero dos cajas", model: "whisperx:small", attempts: 1 });
  });

  it("un fallo del motor cuenta como intento y deja pendiente con reintento", async () => {
    const queue = new MemQueue([candidate("m1")]);
    const outcome = await transcribeVoiceNote(queue.items[0]!, depsOf(queue, fakeTranscriber([new TranscriptionError("tiempo agotado")]), new MutableClock(T0)));
    expect(outcome).toBe("pendiente");
    expect(queue.saves[0]!.transcription).toMatchObject({ status: "pendiente", attempts: 1, lastError: "tiempo agotado" });
  });

  it("un audio que no se puede leer también cuenta como fallo, sin lanzar", async () => {
    const queue = new MemQueue([candidate("m1")]);
    const outcome = await transcribeVoiceNote(queue.items[0]!, depsOf(queue, fakeTranscriber([]), new MutableClock(T0), false));
    expect(outcome).toBe("pendiente");
    expect(queue.saves[0]!.transcription!.lastError).toBe("no existe");
  });
});

describe("cola y trabajador", () => {
  it("un fallo permanente recorre 1, 5, 30 min y termina en fallida; no se reintenta antes de tiempo", async () => {
    const queue = new MemQueue([candidate("m1")]);
    const clock = new MutableClock(T0);
    const engine = fakeTranscriber([new TranscriptionError("x"), new TranscriptionError("x"), new TranscriptionError("x"), new TranscriptionError("x")]);
    const deps = depsOf(queue, engine, clock);

    const pasos: string[] = [];
    for (const minutos of [0, 0.5, 1, 6, 36]) {
      clock.current = new Date(T0.getTime() + minutos * MIN);
      const r = await runTranscriptionTick(deps, 1);
      pasos.push(`${minutos}:${r.processed}`);
    }
    // 0 min: intento 1. 0.5: aún no toca. 1: intento 2. 6: intento 3 (5 min tras el 2). 36: intento 4 (30 min tras el 3).
    expect(pasos).toEqual(["0:1", "0.5:0", "1:1", "6:1", "36:1"]);
    expect(engine.calls).toBe(4);
    expect(queue.items[0]!.transcription).toMatchObject({ status: "fallida", attempts: 4, nextAttemptAt: null });

    clock.current = new Date(T0.getTime() + 999 * MIN);
    expect((await runTranscriptionTick(deps, 1)).processed).toBe(0);
  });

  it("un reintento que sale bien termina transcrita", async () => {
    const queue = new MemQueue([candidate("m1")]);
    const clock = new MutableClock(T0);
    const deps = depsOf(queue, fakeTranscriber([new TranscriptionError("temporal"), "ya va"]), clock);
    await runTranscriptionTick(deps, 1);
    clock.current = new Date(T0.getTime() + 1 * MIN);
    await runTranscriptionTick(deps, 1);
    expect(queue.items[0]!.transcription).toMatchObject({ status: "transcrita", text: "ya va", attempts: 2 });
  });

  it("procesa notas de cualquier origen: el trabajador no distingue historial de tiempo real", async () => {
    const queue = new MemQueue([candidate("historial"), candidate("directo")]);
    const r = await runTranscriptionTick(depsOf(queue, fakeTranscriber(["a", "b"]), new MutableClock(T0)), 5);
    expect(r.processed).toBe(2);
    expect(queue.items.every((c) => c.transcription?.status === "transcrita")).toBe(true);
  });

  it("concurrencia 1: nunca dos transcripciones a la vez, también con el bucle en marcha", async () => {
    const queue = new MemQueue([candidate("a"), candidate("b"), candidate("c")]);
    const engine = fakeTranscriber(["1", "2", "3"]);
    const worker = startTranscriptionWorker({ deps: depsOf(queue, engine, new MutableClock(T0)), intervalMs: 1, batchSize: 2 });
    await new Promise((r) => setTimeout(r, 30));
    worker.stop();
    await worker.idle();
    expect(engine.maxConcurrent).toBe(1);
    expect(queue.items.every((c) => c.transcription?.status === "transcrita")).toBe(true);
  });

  it("el bucle se detiene y no vuelve a trabajar", async () => {
    const queue = new MemQueue([]);
    const worker = startTranscriptionWorker({ deps: depsOf(queue, fakeTranscriber([]), new MutableClock(T0)), intervalMs: 1 });
    worker.stop();
    await worker.idle();
    queue.items.push(candidate("tarde"));
    await new Promise((r) => setTimeout(r, 10));
    expect(queue.saves).toHaveLength(0);
  });
});

describe("adaptador whisperx CLI", () => {
  const envelopeOk = JSON.stringify({ tool: "whisperx-transcriber", status: "ok", transcript: "hola mundo", segments: [] });

  it("llama al intérprete con argumentos separados (sin shell) y devuelve el texto del envelope", async () => {
    const calls: Array<{ file: string; args: string[]; env?: Record<string, string> }> = [];
    const t = createWhisperxCliTranscriber({
      python: "/venv/bin/python",
      script: "/caja/whisperx_transcriber_cli.py",
      model: "small",
      language: "es",
      timeoutMs: 5000,
      env: { WHISPERX_BIN: "/bin/whisperx" },
      execFile: async (file, args, options) => {
        calls.push({ file, args, env: options.env });
        return { stdout: envelopeOk };
      },
    });
    const out = await t.transcribe({ bytes: new Uint8Array([9]), mimeType: "audio/ogg; codecs=opus" });
    expect(out.text).toBe("hola mundo");
    expect(calls[0]!.file).toBe("/venv/bin/python");
    expect(calls[0]!.args.slice(0, 1)).toEqual(["/caja/whisperx_transcriber_cli.py"]);
    expect(calls[0]!.args).toContain("--no-align");
    expect(calls[0]!.args[calls[0]!.args.indexOf("--audio") + 1]).toMatch(/nota\.ogg$/);
    expect(calls[0]!.env?.WHISPERX_BIN).toBe("/bin/whisperx");
    expect(t.model).toBe("whisperx:small");
  });

  it("borra el directorio temporal aunque falle", async () => {
    let dir = "";
    const t = createWhisperxCliTranscriber({
      python: "p",
      script: "s",
      model: "small",
      language: "es",
      timeoutMs: 1000,
      execFile: async (_f, args) => {
        dir = args[args.indexOf("--output") + 1]!;
        throw Object.assign(new Error("exit 1"), { code: 1, stdout: "" });
      },
    });
    await expect(t.transcribe({ bytes: new Uint8Array([1]), mimeType: "audio/ogg" })).rejects.toBeInstanceOf(TranscriptionError);
    const { existsSync } = await import("node:fs");
    expect(existsSync(dir)).toBe(false);
  });

  it("timeout se convierte en error de transcripción reintentable", async () => {
    const t = createWhisperxCliTranscriber({
      python: "p",
      script: "s",
      model: "small",
      language: "es",
      timeoutMs: 1000,
      execFile: async () => {
        throw Object.assign(new Error("timeout"), { killed: true });
      },
    });
    await expect(t.transcribe({ bytes: new Uint8Array([1]), mimeType: "audio/ogg" })).rejects.toThrow("tiempo agotado");
  });

  it("envelope con status error o salida no JSON no produce texto", async () => {
    const make = (stdout: string) =>
      createWhisperxCliTranscriber({ python: "p", script: "s", model: "small", language: "es", timeoutMs: 1, execFile: async () => ({ stdout }) });
    await expect(make(JSON.stringify({ status: "error" })).transcribe({ bytes: new Uint8Array([1]), mimeType: "audio/ogg" })).rejects.toThrow("reportó error");
    await expect(make(JSON.stringify({ status: "ok", transcript: "", exit_code: 1 })).transcribe({ bytes: new Uint8Array([1]), mimeType: "audio/ogg" })).rejects.toThrow("código 1");
    await expect(make(JSON.stringify({ status: "ok", transcript: "", exit_code: 0 })).transcribe({ bytes: new Uint8Array([1]), mimeType: "audio/ogg" })).resolves.toEqual({ text: "" });
    await expect(make("basura").transcribe({ bytes: new Uint8Array([1]), mimeType: "audio/ogg" })).rejects.toThrow("no válida");
  });
});

describe("motivo real del fallo (sin texto genérico)", () => {
  it("un error no tipado del audio conserva su código y su mensaje, sin rutas", async () => {
    const queue = new MemQueue([candidate("m1")]);
    const deps = {
      ...depsOf(queue, fakeTranscriber([]), new MutableClock(T0)),
      audio: {
        async getBytes(): Promise<Uint8Array> {
          throw Object.assign(new Error("permiso denegado, open '/home/airhon/datos/nota.ogg'"), { code: "EACCES" });
        },
      },
    };
    await transcribeVoiceNote(queue.items[0]!, deps);
    expect(queue.saves[0]!.transcription!.lastError).toBe("EACCES: permiso denegado, open '<ruta>'");
  });

  it("un motor que lanza un error genérico deja su mensaje", async () => {
    const queue = new MemQueue([candidate("m1")]);
    await transcribeVoiceNote(queue.items[0]!, depsOf(queue, fakeTranscriber([new TypeError("x is not a function")]), new MutableClock(T0)));
    expect(queue.saves[0]!.transcription!.lastError).toBe("x is not a function");
  });
});

describe("adaptador whisperx CLI: motivo del fallo", () => {
  const audio = { bytes: new Uint8Array([1]), mimeType: "audio/ogg" };

  /** Motor que sale con `code` y deja `stdout` y `stderr` como lo haría execFile. */
  const conFallo = (stdout: string, stderr: string, code: number | string = 1) =>
    createWhisperxCliTranscriber({
      python: "/venv/bin/python",
      script: "/caja/whisperx_transcriber_cli.py",
      model: "small",
      language: "es",
      timeoutMs: 1000,
      execFile: async () => {
        throw Object.assign(new Error(`exit ${String(code)}`), { code, stdout, stderr });
      },
    });

  it("un CLI que sale con código 1 y envelope de error produce ese mensaje concreto", async () => {
    const stdout = JSON.stringify({ tool: "whisperx-transcriber", status: "error", error: "Modelo no soportado: huge" });
    await expect(conFallo(stdout, "").transcribe(audio)).rejects.toThrow("Modelo no soportado: huge");
  });

  it("sin envelope, el motivo es la última línea de error de stderr", async () => {
    await expect(conFallo("", "Cargando\nRuntimeError: CUDA out of memory\n").transcribe(audio)).rejects.toThrow(
      "motor de transcripción falló (código 1): RuntimeError: CUDA out of memory",
    );
  });

  it("envelope con exit_code distinto de cero añade el motivo de stderr", async () => {
    const stdout = JSON.stringify({ tool: "whisperx-transcriber", status: "ok", transcript: "", exit_code: 1 });
    await expect(conFallo(stdout, "ValueError: modelo no descargable\n").transcribe(audio)).rejects.toThrow(
      "motor de transcripción terminó con código 1: ValueError: modelo no descargable",
    );
  });

  it("un fallo de arranque (intérprete inexistente) se describe con su código y sin rutas", async () => {
    await expect(conFallo("", "", "ENOENT").transcribe(audio)).rejects.toThrow("motor de transcripción falló (código ENOENT)");
    const t = createWhisperxCliTranscriber({
      python: "/no/existe/python",
      script: "s",
      model: "small",
      language: "es",
      timeoutMs: 1000,
      execFile: async () => {
        throw Object.assign(new Error("spawn /no/existe/python ENOENT"), { code: "ENOENT", stdout: "", stderr: "" });
      },
    });
    await expect(t.transcribe(audio)).rejects.toThrow("motor de transcripción falló (código ENOENT): spawn <ruta> ENOENT");
  });

  it("pasa --keep-cache: sin él el CLI borra la caché de modelos al terminar cada nota", async () => {
    const calls: string[][] = [];
    const t = createWhisperxCliTranscriber({
      python: "p",
      script: "s",
      model: "small",
      language: "es",
      timeoutMs: 1000,
      execFile: async (_file, args) => {
        calls.push(args);
        return { stdout: JSON.stringify({ status: "ok", transcript: "x", exit_code: 0 }) };
      },
    });
    await t.transcribe(audio);
    expect(calls[0]).toContain("--keep-cache");
  });

  it("el resultado guardado en el mensaje lleva el motivo que dio el CLI", async () => {
    const queue = new MemQueue([candidate("m1")]);
    await transcribeVoiceNote(queue.items[0]!, depsOf(queue, conFallo("", "RuntimeError: CUDA out of memory\n"), new MutableClock(T0)));
    expect(queue.saves[0]!.transcription!.lastError).toBe("motor de transcripción falló (código 1): RuntimeError: CUDA out of memory");
  });
});

describe.skipIf(process.platform === "win32")("adaptador whisperx CLI con proceso real (execFile sin inyectar)", () => {
  // Temporales en ~/.cache/mcg-work (no en /tmp): scripts de shell que imitan al CLI.
  let dir: string;
  beforeAll(async () => {
    const root = join(homedir(), ".cache", "mcg-work", "tests");
    await mkdir(root, { recursive: true });
    dir = await mkdtemp(join(root, "whisperx-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const scriptFalso = async (name: string, cuerpo: string): Promise<string> => {
    const ruta = join(dir, name);
    await writeFile(ruta, `#!/bin/sh\n${cuerpo}\n`, { mode: 0o700 });
    return ruta;
  };
  const audio = { bytes: new Uint8Array([1]), mimeType: "audio/ogg" };

  it("un CLI que sale con código 1 y deja su motivo en stderr: ese motivo llega al resultado", async () => {
    const python = await scriptFalso("sin-envelope.sh", 'echo "Cargando modelo" 1>&2\necho "RuntimeError: CUDA out of memory" 1>&2\nexit 1');
    const t = createWhisperxCliTranscriber({ python, script: "s", model: "small", language: "es", timeoutMs: 10_000 });
    await expect(t.transcribe(audio)).rejects.toThrow("motor de transcripción falló (código 1): RuntimeError: CUDA out of memory");
  });

  it("un CLI con envelope de salida 1 (como el real) añade el motivo de stderr", async () => {
    const python = await scriptFalso(
      "envelope-1.sh",
      `echo '{"tool":"whisperx-transcriber","status":"ok","transcript":"","exit_code":1}'\necho "ValueError: modelo no descargable" 1>&2\nexit 1`,
    );
    const t = createWhisperxCliTranscriber({ python, script: "s", model: "small", language: "es", timeoutMs: 10_000 });
    await expect(t.transcribe(audio)).rejects.toThrow("motor de transcripción terminó con código 1: ValueError: modelo no descargable");
  });

  it("un CLI que termina bien devuelve el texto del envelope", async () => {
    const python = await scriptFalso("ok.sh", `echo '{"tool":"whisperx-transcriber","status":"ok","transcript":"hola mundo","exit_code":0}'`);
    const t = createWhisperxCliTranscriber({ python, script: "s", model: "small", language: "es", timeoutMs: 10_000 });
    await expect(t.transcribe(audio)).resolves.toEqual({ text: "hola mundo" });
  });

  it("un intérprete inexistente produce el código ENOENT y el motivo de Node, sin rutas", async () => {
    const t = createWhisperxCliTranscriber({
      python: join(dir, "no-existe"),
      script: "s",
      model: "small",
      language: "es",
      timeoutMs: 10_000,
    });
    await expect(t.transcribe(audio)).rejects.toThrow("motor de transcripción falló (código ENOENT): spawn <ruta> ENOENT");
  });
});

describe("estado en el contenido del mensaje", () => {
  it("readTranscription ignora datos corruptos", () => {
    expect(readTranscription({ media: { transcription: { status: "x" } } })).toBeNull();
    expect(readTranscription({ media: {} })).toBeNull();
    expect(readTranscription(null)).toBeNull();
  });

  it("carryTranscription conserva la transcripción si el audio es el mismo y la descarta si cambia", () => {
    const stored = { media: { objectKey: "media/o/x", transcription: transcribedState(null, "hola", "m", T0) } };
    const incoming: HistoryContent = { type: "media", media: { kind: "audio", mimeType: "audio/ogg", fileName: null, fileSize: null, sha256: null, objectKey: "media/o/x", voiceNote: true, unavailableReason: null, caption: null } };
    expect(carryTranscription(incoming, stored)).toMatchObject({ media: { transcription: { text: "hola" } } });
    const otro = { ...incoming, media: { ...incoming.media, objectKey: "media/o/otra" } } as HistoryContent;
    expect(carryTranscription(otro, stored)).toBe(otro);
  });

  it("transcriptionForExport: pendiente, fallida y transcrita", () => {
    expect(transcriptionForExport({ media: { objectKey: "k" } })).toBe("[transcripción pendiente]");
    expect(transcriptionForExport({ media: { objectKey: "k", transcription: failedState(null, "x", null, T0) } })).toBe("[transcripción pendiente]");
    expect(transcriptionForExport({ media: { objectKey: null, unavailableReason: "no_disponible" } })).toBe("[audio no disponible]");
    expect(transcriptionForExport({ media: { objectKey: "k", transcription: transcribedState(null, "hola", "m", T0) } })).toBe("hola");
  });
});
