import { beforeEach, describe, expect, it, vi } from "vitest";
import { Gateway } from "../src/gateway";
import { BaileysClient } from "../src/socket";
import { CHANNEL, CONTACT, ORG, fakeLogger, makeHarness } from "./helpers";

/**
 * Unidad 2d (D69, alcance 1 en vivo, y D64 en contactos): el cableado completo desde el socket de Baileys simulado.
 * El socket entrega el WAMessage tal cual; el mensaje debe salir con su hora real, o con la hora de recepción del
 * reloj inyectado y un aviso, nunca con 1970.
 */

const { fabricarSocket } = vi.hoisted(() => ({ fabricarSocket: vi.fn() }));

vi.mock("@whiskeysockets/baileys", async (importOriginal) => {
  const original = await importOriginal<typeof import("@whiskeysockets/baileys")>();
  return { ...original, makeWASocket: (...args: unknown[]) => fabricarSocket(...args) };
});

/** Hora real de la captura (dato permitido), en segundos: 2026-12-19T22:15:50Z. */
const SEG_REAL = 1797718550;
const ISO_REAL = "2026-12-19T22:15:50.000Z";
/** Reloj de recepción inyectado en el gateway (sintético). */
const RECEPCION = 1_750_000_000_000;
/** Reloj de la tienda de historial en la prueba: distinto de RECEPCION para que una marca de recepción se distinga del reloj. */
const RELOJ_TIENDA = 1_900_000_000_000;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Socket de Baileys simulado: guarda los oyentes de `ev` y los dispara con `emitir`. */
function socketFalso() {
  const oyentes = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    ev: {
      on: (nombre: string, oyente: (...args: unknown[]) => void) => {
        oyentes.set(nombre, [...(oyentes.get(nombre) ?? []), oyente]);
      },
    },
    emitir: (nombre: string, ...args: unknown[]) => {
      for (const oyente of oyentes.get(nombre) ?? []) oyente(...args);
    },
    end: () => undefined,
  };
}

/** Gateway con su cliente Baileys sobre un socket simulado, con el reloj de recepción inyectado. */
function conectar(ahora: () => number) {
  const sock = socketFalso();
  fabricarSocket.mockReturnValue(sock);
  const logger = fakeLogger();
  const core = { postInbound: vi.fn().mockResolvedValue(undefined), postHealth: vi.fn().mockResolvedValue(undefined) };
  const history = makeHarness();
  history.setNow(RELOJ_TIENDA);
  const client = new BaileysClient("sesion-de-prueba", {} as never, {}, true, () => false, ahora);
  (client as unknown as { openSocket: (state: unknown) => void }).openSocket({ creds: { accountSyncCounter: 0 }, keys: {} });
  new Gateway({ organizationId: ORG, channelId: CHANNEL } as never, logger as never, client, core as never, {} as never, history.service, ahora);
  return { sock, core, logger, history };
}

/** WAMessage de texto entrante como lo entrega Baileys. */
function crudo(over: Record<string, unknown> = {}) {
  return {
    key: { remoteJid: CONTACT, fromMe: false, id: "W1" },
    message: { conversation: "hola" },
    pushName: "Nombre Sintetico",
    messageTimestamp: SEG_REAL,
    ...over,
  };
}

function primerEvento(core: { postInbound: { mock: { calls: unknown[][] } } }): Record<string, unknown> {
  return core.postInbound.mock.calls[0]?.[0] as Record<string, unknown>;
}

beforeEach(() => {
  fabricarSocket.mockReset();
});

describe("camino en vivo: la hora del mensaje sale del socket con el conversor (D69)", () => {
  it("(b1) un messageTimestamp Long lleva su hora real en occurredAt y su pushName en esa misma marca", async () => {
    const { sock, core } = conectar(() => RECEPCION);
    sock.emitir("messages.upsert", { messages: [crudo({ messageTimestamp: { low: SEG_REAL, high: 0, unsigned: true } })], type: "notify" });
    await flush();

    expect(primerEvento(core)).toMatchObject({
      occurredAt: ISO_REAL,
      contactDisplayName: "Nombre Sintetico",
      contactDisplayNameMarca: SEG_REAL * 1000,
    });
  });

  it("(b2) sin hora válida usa la hora de recepción del reloj inyectado y deja aviso con el id; nunca 1970", async () => {
    for (const valor of [0, undefined, "abc"]) {
      const { sock, core, logger } = conectar(() => RECEPCION);
      sock.emitir("messages.upsert", { messages: [crudo({ key: { remoteJid: CONTACT, fromMe: false, id: "W9" }, messageTimestamp: valor })], type: "notify" });
      await flush();

      const evento = primerEvento(core);
      expect(evento).toMatchObject({ occurredAt: new Date(RECEPCION).toISOString(), contactDisplayNameMarca: RECEPCION });
      expect(String(evento.occurredAt).startsWith("1970")).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith({ messageId: "W9" }, "gateway.hora_mensaje_invalida");
    }
  });
});

describe("contactos del socket: la marca es la hora de recepción, explícita (D64)", () => {
  it("(b4) contacts.upsert y messaging-history.set guardan su nombre con la hora de recepción del reloj inyectado", async () => {
    const { sock, history } = conectar(() => RECEPCION);
    sock.emitir("contacts.upsert", [{ id: CONTACT, name: "Contacto Sintetico" }]);
    await flush();
    expect(history.store.getName(CONTACT)).toMatchObject({ name: "Contacto Sintetico", source: "address_book", marca: RECEPCION });

    sock.emitir("messaging-history.set", {
      syncType: 3,
      isLatest: false,
      chats: [],
      messages: [],
      contacts: [{ id: CONTACT, notify: "Nombre Notify" }],
      peerDataRequestSessionId: null,
    });
    await flush();
    expect(history.store.getName(CONTACT)).toMatchObject({ name: "Contacto Sintetico", marca: RECEPCION });
  });
});
