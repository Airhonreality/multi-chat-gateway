import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fabrica } = vi.hoisted(() => ({ fabrica: { creados: [] as unknown[] } }));

vi.mock("@whiskeysockets/baileys", async (importOriginal) => {
  const original = await importOriginal<typeof import("@whiskeysockets/baileys")>();
  return {
    ...original,
    makeWASocket: () => {
      const sock = socketFalso();
      fabrica.creados.push(sock);
      return sock;
    },
  };
});

import { BaileysClient } from "../src/socket";

/*
 * Reconexión del socket (C3 y C4 de la ronda de estabilidad).
 * - C3: la espera crece 1 s, 2 s, 4 s… hasta 30 s, y vuelve a 1 s solo cuando la conexión abre.
 * - C4: un 440 (connectionReplaced) no reconecta: otro cliente tomó la sesión y reconectar la expulsaría.
 */

function socketFalso() {
  const ev = new EventEmitter();
  return {
    ev: Object.assign(ev, { createBufferedFunction: <T>(f: T) => f }),
    authState: { creds: {}, keys: { set: vi.fn(async () => undefined), get: vi.fn(async () => ({})) } },
    keys: { set: vi.fn(async () => undefined), get: vi.fn(async () => ({})) },
    end: vi.fn(),
  };
}

/** Error con la forma de Boom que usa Baileys para el cierre. */
const cierre = (statusCode: number) => ({ error: Object.assign(new Error(`cierre ${statusCode}`), { output: { statusCode } }) });

function arrancar() {
  const cliente = new BaileysClient("sesion-de-prueba", {} as never, {});
  const abrir = () => (cliente as unknown as { openSocket: (s: unknown) => void }).openSocket({ creds: {}, keys: {} });
  abrir();
  return { cliente, abrir, ultimo: () => fabrica.creados[fabrica.creados.length - 1] as ReturnType<typeof socketFalso> };
}

function cerrar(sock: ReturnType<typeof socketFalso>, statusCode: number) {
  sock.ev.emit("connection.update", { connection: "close", lastDisconnect: cierre(statusCode) });
}

beforeEach(() => {
  vi.useFakeTimers();
  fabrica.creados.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("reconexión del socket", () => {
  it("C3: la espera crece 1 s, 2 s, 4 s y no se reinicia al reabrir un socket de reintento", async () => {
    const { ultimo } = arrancar();
    expect(fabrica.creados).toHaveLength(1);

    cerrar(ultimo(), 408);
    await vi.advanceTimersByTimeAsync(999);
    expect(fabrica.creados).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fabrica.creados).toHaveLength(2); // 1 s

    cerrar(ultimo(), 408);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fabrica.creados).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fabrica.creados).toHaveLength(3); // 2 s

    cerrar(ultimo(), 408);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(fabrica.creados).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(fabrica.creados).toHaveLength(4); // 4 s
  });

  it("C3: la espera tiene tope de 30 s", async () => {
    const { ultimo } = arrancar();
    for (let i = 0; i < 8; i++) {
      cerrar(ultimo(), 408);
      await vi.advanceTimersByTimeAsync(30_000);
    }
    const antes = fabrica.creados.length;
    cerrar(ultimo(), 408);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fabrica.creados.length).toBe(antes);
    await vi.advanceTimersByTimeAsync(1);
    expect(fabrica.creados.length).toBe(antes + 1);
  });

  it("C3: al abrir la conexión la espera vuelve a 1 s", async () => {
    const { ultimo } = arrancar();
    cerrar(ultimo(), 408);
    await vi.advanceTimersByTimeAsync(1_000); // 2º socket
    cerrar(ultimo(), 408);
    await vi.advanceTimersByTimeAsync(2_000); // 3º socket
    ultimo().ev.emit("connection.update", { connection: "open" });
    cerrar(ultimo(), 408);
    const antes = fabrica.creados.length;
    await vi.advanceTimersByTimeAsync(999);
    expect(fabrica.creados.length).toBe(antes);
    await vi.advanceTimersByTimeAsync(1);
    expect(fabrica.creados.length).toBe(antes + 1);
  });

  it("C4: un 440 (connectionReplaced) no reconecta: el gateway se queda parado", async () => {
    const { cliente, ultimo } = arrancar();
    const antes = fabrica.creados.length;
    cerrar(ultimo(), 440);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fabrica.creados.length).toBe(antes);
    expect(cliente.isConnected).toBe(false);
  });
});
