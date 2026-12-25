import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COLECCION_FIJADOS,
  ESPERA_BASE_RESYNC_MS,
  INTENTOS_RESYNC_MAX,
  RecolectorFijados,
  ResincronizacionFijados,
  esperarFinDeBuffer,
} from "../src/app-state-resync";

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
 *
 * Tras la resincronización, el gateway envía al núcleo la lista completa de fijados vista durante el intento, pero solo si
 * la instantánea se aplicó (la versión guardada de la colección es mayor que 0) y los eventos se han liberado. Un intento
 * incompleto o con error no envía nada.
 */

const A = "5215510000001@s.whatsapp.net";
const B = "5215510000002@s.whatsapp.net";
const PIN_MS = 1_750_000_000_000;

function registro() {
  return { info: vi.fn(), warn: vi.fn() };
}

function piezas(
  resincronizar: (...a: unknown[]) => Promise<void> = async () => undefined,
  versionGuardada = 1,
  identidadesLid?: () => Promise<void>,
) {
  const log = registro();
  const resync = vi.fn(resincronizar);
  const reiniciarVersion = vi.fn(async (_coleccion: string) => undefined);
  const programar = vi.fn((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancelar = vi.fn((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const recolector = new RecolectorFijados();
  const esperarVaciado = vi.fn(async () => undefined);
  const version = vi.fn(async (_coleccion: string) => versionGuardada);
  const enviarFijados = vi.fn(async (_chatJids: string[]) => undefined);
  const identidades = vi.fn(identidadesLid ?? (async () => undefined));
  const r = new ResincronizacionFijados({
    reiniciarVersion,
    resincronizar: resync,
    log,
    programar,
    cancelar,
    versionGuardada: version,
    esperarVaciado,
    recolector,
    enviarFijados,
    identidadesLid: identidades,
  });
  return { r, log, resync, reiniciarVersion, programar, cancelar, recolector, esperarVaciado, version, enviarFijados, identidades };
}

function socketFalso(versionGuardada = 5) {
  const ev = new EventEmitter();
  const keys = {
    set: vi.fn(async () => undefined),
    get: vi.fn(async () => ({ regular_low: { version: versionGuardada } })),
  };
  const resyncAppState = vi.fn(async () => undefined);
  return {
    ev: Object.assign(ev, { createBufferedFunction: <T>(f: T) => f, isBuffering: () => false }),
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

describe("ResincronizacionFijados: la lista de fijados solo se envía tras una instantánea completa (R3)", () => {
  it("(i) instantánea completa: envía los fijados vistos durante el intento; el que WhatsApp quita no va", async () => {
    const p = piezas(async () => {
      // Mientras dura el intento llegan los fijados de la instantánea: A fijado y B desfijado.
      p.recolector.observar([
        { id: A, pinned: PIN_MS },
        { id: B, pinned: PIN_MS },
      ]);
      p.recolector.observar([{ id: B, pinned: null }]);
    });
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);

    expect(p.enviarFijados).toHaveBeenCalledTimes(1);
    expect(p.enviarFijados).toHaveBeenCalledWith([A]);
    expect(p.log.info).toHaveBeenCalledWith(expect.objectContaining({ coleccion: "regular_low", fijados: 1 }), "gateway.fijados.resync_ok");
  });

  it("(ii) instantánea incompleta (versión 0 tras resincronizar): no envía nada, lo registra y reintenta", async () => {
    const p = piezas(undefined, 0);
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);

    expect(p.enviarFijados).not.toHaveBeenCalled();
    expect(p.log.warn).toHaveBeenCalledWith(expect.objectContaining({ motivo: "instantanea_incompleta", intento: 1 }), expect.any(String));
    await vi.advanceTimersByTimeAsync(ESPERA_BASE_RESYNC_MS);
    expect(p.resync).toHaveBeenCalledTimes(2);
  });

  it("(ii) resincronización con error: no envía nada aunque haya visto fijados parciales", async () => {
    const p = piezas(async () => {
      p.recolector.observar([{ id: A, pinned: PIN_MS }]);
      throw new Error("conexión caída a mitad");
    });
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);

    expect(p.enviarFijados).not.toHaveBeenCalled();
    expect(p.log.warn).toHaveBeenCalledWith(expect.objectContaining({ motivo: "conexión caída a mitad" }), expect.any(String));
  });

  it("(ii) si el envío al núcleo falla, el intento se reintenta entero (reinicia la versión y vuelve a pedir la instantánea)", async () => {
    const p = piezas();
    p.enviarFijados.mockRejectedValueOnce(new Error("núcleo 503"));
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);

    expect(p.log.warn).toHaveBeenCalledWith(expect.objectContaining({ motivo: "núcleo 503" }), expect.any(String));
    await vi.advanceTimersByTimeAsync(ESPERA_BASE_RESYNC_MS);
    expect(p.reiniciarVersion).toHaveBeenCalledTimes(2);
    expect(p.enviarFijados).toHaveBeenCalledTimes(2);
  });

  it("espera a liberar los eventos antes de leer la instantánea y de enviarla", async () => {
    const p = piezas();
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);

    const orden = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0]!;
    expect(orden(p.resync)).toBeLessThan(orden(p.esperarVaciado));
    expect(orden(p.esperarVaciado)).toBeLessThan(orden(p.version));
    expect(orden(p.version)).toBeLessThan(orden(p.enviarFijados));
  });

  it("un intento que se cancela a mitad no envía la lista", async () => {
    const p = piezas(async () => {
      p.r.cancelar();
    });
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);

    expect(p.enviarFijados).not.toHaveBeenCalled();
  });
});

describe("ResincronizacionFijados: identidades LID antes de enviar los fijados (ronda 2026-12-25)", () => {
  it("(i) con instantánea completa, ejecuta las identidades LID una vez y antes de enviar los fijados", async () => {
    const p = piezas(async () => {
      p.recolector.observar([{ id: A, pinned: PIN_MS }]);
    });
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);

    expect(p.identidades).toHaveBeenCalledTimes(1);
    expect(p.enviarFijados).toHaveBeenCalledTimes(1);
    const orden = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0]!;
    expect(orden(p.identidades)).toBeLessThan(orden(p.enviarFijados));
  });

  it("(ii) con instantánea incompleta no ejecuta las identidades LID (no hay lista de fijados que enviar)", async () => {
    const p = piezas(undefined, 0);
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(0);

    expect(p.identidades).not.toHaveBeenCalled();
  });

  it("si las identidades LID fallan, se registra y no se reintenta ni se reenvía la resincronización", async () => {
    const p = piezas(undefined, 1, async () => {
      throw new Error("núcleo caído");
    });
    p.r.iniciar();
    await vi.advanceTimersByTimeAsync(ESPERA_BASE_RESYNC_MS * 2);

    expect(p.identidades).toHaveBeenCalledTimes(1);
    expect(p.resync).toHaveBeenCalledTimes(1);
    expect(p.enviarFijados).toHaveBeenCalledTimes(1);
    expect(p.log.warn).toHaveBeenCalledWith(expect.objectContaining({ motivo: "núcleo caído" }), "gateway.identidades_lid.fallo");
  });
});

describe("RecolectorFijados", () => {
  it("solo recoge mientras está iniciado y devuelve los chats cuyo último estado es fijado", () => {
    const r = new RecolectorFijados();
    r.observar([{ id: A, pinned: PIN_MS }]);
    expect(r.terminar()).toEqual([]);

    r.iniciar();
    r.observar([{ id: A, pinned: PIN_MS }, { id: B, pinned: null }]);
    r.observar([{ id: A, pinned: null }]);
    r.observar([{ id: B, pinned: 0 }]);
    expect(r.terminar()).toEqual([]);
  });

  it("un chat fijado y sin campo pinned en un evento posterior sigue fijado; un evento sin id se ignora", () => {
    const r = new RecolectorFijados();
    r.iniciar();
    r.observar([{ id: A, pinned: PIN_MS }, { pinned: PIN_MS }, { id: B, archived: true }]);
    r.observar([{ id: A, archived: false }]);
    expect(r.terminar()).toEqual([A]);
  });

  it("tras terminar no recoge más", () => {
    const r = new RecolectorFijados();
    r.iniciar();
    expect(r.terminar()).toEqual([]);
    r.observar([{ id: A, pinned: PIN_MS }]);
    expect(r.terminar()).toEqual([]);
  });
});

describe("esperarFinDeBuffer", () => {
  it("espera hasta que Baileys libera el buffer de eventos", async () => {
    let buffering = true;
    let sondeos = 0;
    const ev = {
      isBuffering: () => {
        sondeos += 1;
        if (sondeos >= 3) buffering = false;
        return buffering;
      },
    };
    const espera = esperarFinDeBuffer(ev, { intervaloMs: 10, maxMs: 1_000 });
    await vi.advanceTimersByTimeAsync(100);
    await expect(espera).resolves.toBeUndefined();
    expect(sondeos).toBeGreaterThanOrEqual(3);
  });

  it("si el buffer no se libera a tiempo, rechaza (el intento se reintenta y no se envía nada)", async () => {
    const espera = expect(esperarFinDeBuffer({ isBuffering: () => true }, { intervaloMs: 10, maxMs: 100 })).rejects.toThrow(
      /buffer/,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await espera;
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

  it("tras una instantánea completa envía a onFijadosCompletos la lista de fijados que llegó durante la resincronización", async () => {
    const sock = socketFalso(5);
    fabrica.sock = sock;
    const onFijadosCompletos = vi.fn(async (_jids: string[]) => undefined);
    const cliente = new BaileysClient("sesion-de-prueba", {} as never, { onChatState: vi.fn(), onFijadosCompletos });
    sock.resyncAppState.mockImplementation(async () => {
      sock.ev.emit("chats.update", [{ id: A, pinned: PIN_MS }, { id: B, pinned: PIN_MS }]);
      sock.ev.emit("chats.update", [{ id: B, pinned: null }]);
    });

    (cliente as unknown as { openSocket: (s: unknown) => void }).openSocket({ creds: {}, keys: sock.keys });
    sock.ev.emit("connection.update", { connection: "open" });
    await vi.advanceTimersByTimeAsync(0);

    expect(onFijadosCompletos).toHaveBeenCalledWith([A]);
  });
});
