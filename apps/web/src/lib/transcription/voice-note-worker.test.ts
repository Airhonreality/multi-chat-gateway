import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveContainer } from "@agency/db";

const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/log/logger", () => ({ logger }));

import {
  GLOBAL_KEY,
  resolveVoiceNoteWorkerConfig,
  startVoiceNoteWorkerFromEnv,
  type WhisperxProbe,
} from "./voice-note-worker";

const HOME = "/home/operador";
const TOOLBOX = `${HOME}/Agentic_Toolbox/whisperx_transcriber`;
const PY = `${TOOLBOX}/.venv/bin/python`;
const CLI = `${TOOLBOX}/whisperx_transcriber_cli.py`;
const BIN = `${HOME}/.local/bin/whisperx`;

/** Sonda de ficheros: solo existen las rutas indicadas. */
function probe(present: string[]): WhisperxProbe {
  return { home: HOME, exists: (path) => present.includes(path) };
}
/** Instalación real: intérprete del CLI, script y binario whisperx en sus rutas por defecto. */
const INSTALADA = probe([PY, CLI, BIN]);

const fakeContainer = {
  voiceNotes: { findDue: async () => [], saveTranscription: async () => {} },
  clock: { now: () => new Date("2026-12-15T14:00:00.000Z") },
} as unknown as LiveContainer;
const fakeStorage = { getBytes: async () => new Uint8Array([1]) };

afterEach(() => {
  const registry = globalThis as unknown as Record<string, { stop(): void } | undefined>;
  registry[GLOBAL_KEY]?.stop();
  delete registry[GLOBAL_KEY];
  vi.clearAllMocks();
});

describe("resolveVoiceNoteWorkerConfig", () => {
  it("sin VOICE_TRANSCRIPTION queda desactivada y dice por qué", () => {
    const r = resolveVoiceNoteWorkerConfig({}, INSTALADA);
    expect(r).toEqual({ enabled: false, reason: expect.stringContaining("VOICE_TRANSCRIPTION") });
  });

  it("con whisperx y la instalación por defecto presente, se activa con sus rutas reales", () => {
    const r = resolveVoiceNoteWorkerConfig({ VOICE_TRANSCRIPTION: "whisperx" }, INSTALADA);
    expect(r).toEqual({
      enabled: true,
      transcriber: { python: PY, script: CLI, model: "small", language: "es", timeoutMs: 600_000, env: { WHISPERX_BIN: BIN } },
      intervalMs: 60_000,
    });
  });

  it("con whisperx y sin instalación, queda desactivada y nombra la ruta que falta", () => {
    const r = resolveVoiceNoteWorkerConfig({ VOICE_TRANSCRIPTION: "whisperx" }, probe([]));
    expect(r).toEqual({ enabled: false, reason: expect.stringContaining(PY) });
  });

  it("las variables explícitas mandan sobre los valores por defecto", () => {
    const env = {
      VOICE_TRANSCRIPTION: "whisperx",
      WHISPERX_PYTHON: "/opt/py/bin/python",
      WHISPERX_CLI: "/opt/cli/whisperx_transcriber_cli.py",
      WHISPERX_BIN: "/opt/bin/whisperx",
      WHISPERX_MODEL: "base",
      WHISPERX_LANGUAGE: "en",
      WHISPERX_TIMEOUT_MS: "5000",
      VOICE_TRANSCRIPTION_INTERVAL_MS: "1000",
    };
    const r = resolveVoiceNoteWorkerConfig(env, probe(["/opt/py/bin/python", "/opt/cli/whisperx_transcriber_cli.py", "/opt/bin/whisperx"]));
    expect(r).toEqual({
      enabled: true,
      transcriber: {
        python: "/opt/py/bin/python",
        script: "/opt/cli/whisperx_transcriber_cli.py",
        model: "base",
        language: "en",
        timeoutMs: 5000,
        env: { WHISPERX_BIN: "/opt/bin/whisperx" },
      },
      intervalMs: 1000,
    });
  });

  it("una ruta explícita que no existe desactiva y nombra la variable", () => {
    const r = resolveVoiceNoteWorkerConfig({ VOICE_TRANSCRIPTION: "whisperx", WHISPERX_CLI: "/no/cli.py" }, probe([PY]));
    expect(r).toEqual({ enabled: false, reason: expect.stringContaining("WHISPERX_CLI") });
  });

  it("WHISPERX_BIN por defecto solo se usa si el binario existe; si no, el CLI busca en PATH", () => {
    const r = resolveVoiceNoteWorkerConfig({ VOICE_TRANSCRIPTION: "whisperx" }, probe([PY, CLI]));
    expect(r.enabled).toBe(true);
    if (r.enabled) expect(r.transcriber.env).toBeUndefined();
  });

  it("valores numéricos no válidos usan el valor por defecto", () => {
    const r = resolveVoiceNoteWorkerConfig(
      { VOICE_TRANSCRIPTION: "whisperx", WHISPERX_TIMEOUT_MS: "abc", VOICE_TRANSCRIPTION_INTERVAL_MS: "-5" },
      INSTALADA,
    );
    expect(r.enabled).toBe(true);
    if (r.enabled) {
      expect(r.transcriber.timeoutMs).toBe(600_000);
      expect(r.intervalMs).toBe(60_000);
    }
  });
});

describe("startVoiceNoteWorkerFromEnv", () => {
  it("sin VOICE_TRANSCRIPTION no arranca y lo registra como desactivada", () => {
    const worker = startVoiceNoteWorkerFromEnv(fakeContainer, fakeStorage, {}, INSTALADA);
    expect(worker).toBeNull();
    expect(logger.info).toHaveBeenCalledWith("transcription.disabled", { reason: expect.stringContaining("VOICE_TRANSCRIPTION") });
  });

  it("con whisperx mal configurado no arranca y avisa en warn", () => {
    const worker = startVoiceNoteWorkerFromEnv(fakeContainer, fakeStorage, { VOICE_TRANSCRIPTION: "whisperx" }, probe([]));
    expect(worker).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith("transcription.disabled", { reason: expect.stringContaining(PY) });
  });

  it("con la instalación presente arranca el trabajador y registra el modelo", () => {
    const worker = startVoiceNoteWorkerFromEnv(fakeContainer, fakeStorage, { VOICE_TRANSCRIPTION: "whisperx" }, INSTALADA);
    expect(worker).not.toBeNull();
    expect(logger.info).toHaveBeenCalledWith("transcription.enabled", { model: "whisperx:small" });
    worker!.stop();
  });
});
