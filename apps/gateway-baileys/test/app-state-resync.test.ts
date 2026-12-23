import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResincronizacionFijados, COLECCION_FIJADOS, ESPERA_BASE_RESYNC_MS, INTENTOS_RESYNC_MAX } from "../src/app-state-resync";

const { fabrica } = vi.hoisted(() => ({ fabrica: { sock: null as unknown } }));

vi.mock("@whiskeysockets/baileys", async (importOriginal) => {
  const original = await importOriginal<typeof import("@whiskeysockets/baileys")>();
  return { ...original, makeWASocket: () => fabrica.sock };
});

import { BaileysClient } from "../src/socket";

/*
 * Fijados que no llegan a la base (criterio R3). Baileys solo vuelve a emitir el fijado de un chat con una resincronización
 * de la colección `regular_low` (pin_v1) sin `isInitialSync`; WhatsApp no lo reenvía al reconectar. Al conectar se
 * reinicia la versión de esa colección (así la instantánea llega completa) y se pide la resincronización, una vez por
 * conexión, con reintentos y sin tumbar el gateway.
 */

const A = "5215510000001@s.whatsapp.net";
const PIN_MS = 1_750_000_000_000;

function registro() {
  return { info: vi.fn(), warn: vi.fn() };
}

function piezas(resincronizar: (...a: unknown[]) => Promise<void> = async () => undefined) {
  const log = registro();
  const resync = vi.fn(resincronizar);
  const reiniciarVersion = vi.fn(async (_coleccion: string) => undefined);
  const programar = vi.fn((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancelar = vi.fn((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const r = new ResincronizacionFijados({ reiniciarVersion, resincronizar: resync, log, programar, cancelar });
  return { r, log, resync, reiniciarVersion, programar, cancelar };
}

function socketFalso() {
  const ev = new EventEmitter();
  const keys = { set: vi.fn(async () => undefined), get: vi.fn(async () => ({})) };
  const resyncAppState = vi.fn(async () => undefined);
  return {
    ev: Object.assign(ev, { createBufferedFunction: <T>(f: T) => f }),
    authState: { creds: {}, keys },
    keys,
    resyncAppState,
    end: vi.fn(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ResincronizacionFijados", () => {
  it("al iniciar reinicia la versión de regular_low y pide la resincronización sin isInitialSync, una sola vez", async () => {
    const p = piezas();
    p.r.iniciar();
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);

    expect(COLECCION_FIJADOS).toBe("regular_low");
    expect(p.reiniciarVersion).toHaveBeenCalledTimes(1);
    expect(p.reiniciarVersion).toHaveBeenCalledWith("regular_low");
    expect(p.resync).toHaveBeenCalledTimes(1);
    expect(p.resync).toHaveBeenCalledWith(["regular_low"], false);
    expect(p.reiniciarVersion.mock.invocationCallOrder[0]!).toBeLessThan(p.resync.mock.invocationCallOrder[0]!);
  });

  it("un fallo se registra con su motivo, no lanza, y se reintenta con espera", async () => {
    const p = piezas(vi.fn().mockRejectedValueOnce(new Error("coleccion 404")).mockResolvedValueOnce(undefined) as never);
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);

    expect(p.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ motivo: "coleccion 404", intento: 1, esperaMs: ESPERA_BASE_RESYNC_MS }),
      expect.any(String),
    );
    expect(p.resync).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(ESPERA_BASE_RESYNC_MS);
    expect(p.resync).toHaveBeenCalledTimes(2);
    expect(p.log.info).toHaveBeenCalledWith(expect.objectContaining({ intento: 2 }), expect.any(String));
  });

  it("tras agotar los intentos deja de reintentar y lo registra", async () => {
    const p = piezas(async () => {
      throw new Error("sin red");
    });
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(p.resync).toHaveBeenCalledTimes(INTENTOS_RESYNC_MAX);
    expect(p.log.warn).toHaveBeenLastCalledWith(
      expect.objectContaining({ motivo: "sin red", intentos: INTENTOS_RESYNC_MAX }),
      expect.any(String),
    );
  });

  it("cancelar (cierre del socket) detiene el reintento pendiente", async () => {
    const p = piezas(async () => {
      throw new Error("cerrado");
    });
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);
    p.r.cancelar();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(p.resync).toHaveBeenCalledTimes(1);
  });
});

describe("BaileysClient al conectar", () => {
  it("con la conexión abierta reinicia la versión de regular_low, pide la resincronización y un chats.update con pinned llega a la ruta de estado", async () => {
    const sock = socketFalso();
    fabrica.sock = sock;
    const onChatState = vi.fn();
    const cliente = new BaileysClient("sesion-de-prueba", {} as never, { onChatState });

    (cliente as unknown as { openSocket: (s: unknown) => void }).openSocket({ creds: {}, keys: sock.keys });
    sock.ev.emit("connection.update", { connection: "open" });
    await vi.advanceTimersByTimeAsync(0);

    expect(sock.keys.set).toHaveBeenCalledWith({ "app-state-sync-version": { regular_low: null } });
    expect(sock.resyncAppState).toHaveBeenCalledWith(["regular_low"], false);
    expect(sock.keys.set.mock.invocationCallOrder[0]!).toBeLessThan(sock.resyncAppState.mock.invocationCallOrder[0]!);

    const update = [{ id: A, pinned: PIN_MS }];
    sock.ev.emit("chats.update", update);
    expect(onChatState).toHaveBeenCalledWith(update, false);
  });
});
