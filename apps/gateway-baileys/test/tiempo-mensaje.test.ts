import type { WAMessage } from "@whiskeysockets/baileys";
import { describe, expect, it } from "vitest";
import { segundosDeMensaje } from "../src/message-time";
import { mapWAMessage, type MapContext, type MapResult } from "../src/history/mapper";
import { CHANNEL, ORG, fakeLogger, makeHarness, syncBatch, waMessage } from "./helpers";

/**
 * Unidad 2d (D69, alcance 1): un único conversor de messageTimestamp a segundos. Una hora ausente o cero nunca se
 * convierte en 1970. En vivo se usa la hora de recepción con aviso; en historial el mensaje no se importa (no se
 * inventa fecha) y cuenta como incidencia de hora inválida.
 */

/** Hora real de la captura (dato permitido por la misión), en segundos: 2026-12-19T22:15:50Z. */
const SEG_REAL = 1797718550;
const ISO_REAL = "2026-12-19T22:15:50.000Z";
/** Momento de recepción sintético, distinto de cualquier tiempo de evento. */
const RECEPCION_MS = 1_750_000_060_000;

const ctxHistorial: MapContext = { organizationId: ORG, channelId: CHANNEL, origin: "history", chatName: () => null };

/** El mismo WAMessage con otro messageTimestamp (el helper waMessage solo acepta segundos numéricos). */
function conHora(mensaje: WAMessage, valor: unknown): WAMessage {
  return { ...mensaje, messageTimestamp: valor } as unknown as WAMessage;
}

function ok(result: MapResult): Extract<MapResult, { status: "ok" }> {
  if (result.status !== "ok") throw new Error(`se esperaba ok y llegó ${result.reason}`);
  return result;
}

describe("segundosDeMensaje: único conversor de messageTimestamp (D69)", () => {
  it("un número, un Long {low, high, unsigned} y un objeto con toNumber() dan los mismos segundos", () => {
    expect(segundosDeMensaje(SEG_REAL)).toBe(SEG_REAL);
    expect(segundosDeMensaje({ low: SEG_REAL, high: 0, unsigned: true })).toBe(SEG_REAL);
    expect(segundosDeMensaje({ toNumber: () => SEG_REAL })).toBe(SEG_REAL);
  });

  it("un texto numérico (un Long que ya pasó por JSON) da los segundos", () => {
    expect(segundosDeMensaje(String(SEG_REAL))).toBe(SEG_REAL);
  });

  it("la parte baja del Long se lee sin signo; una parte alta distinta de cero da 2106 o después, fuera de rango: null", () => {
    // Parte baja con el bit de signo activo (3.000.000.000 en int32): se lee sin signo, año 2065, dentro del rango.
    expect(segundosDeMensaje({ low: 3_000_000_000 | 0, high: 0, unsigned: true })).toBe(3_000_000_000);
    // Parte alta 1: 2^32 + 1 = 4.294.967.297 s (año 2106). Fuera del rango fijo de marcas válidas (message-time.ts): null.
    expect(segundosDeMensaje({ low: 1, high: 1, unsigned: true })).toBeNull();
  });

  it("falta, no es finito, es negativo, es cero o no es numérico: null", () => {
    const invalidos: unknown[] = [undefined, null, NaN, Infinity, -1, 0, "0", "-5", "abc", "", {}, { low: 1, high: -1, unsigned: false }];
    for (const valor of invalidos) expect(segundosDeMensaje(valor), String(valor)).toBeNull();
  });

  it("una hora que no cabe en una fecha de JavaScript es null (toISOString lanzaría)", () => {
    expect(segundosDeMensaje({ low: 0, high: 0x7fffffff, unsigned: true })).toBeNull();
  });
});

describe("mapWAMessage: la hora del evento sale del conversor (D69)", () => {
  it("un Long válido da la fecha real del mensaje, no 1970", () => {
    const r = ok(mapWAMessage(conHora(waMessage({ id: "L1", message: { conversation: "hola" } }), { low: SEG_REAL, high: 0, unsigned: true }), ctxHistorial));
    expect(r.event.occurredAt).toBe(ISO_REAL);
  });

  it("en historial, sin hora válida, no inventa fecha: el mensaje queda fuera con el motivo hora_invalida", () => {
    for (const valor of [0, undefined, "abc"]) {
      expect(mapWAMessage(conHora(waMessage({ id: "H1", message: { conversation: "hola" } }), valor), ctxHistorial)).toEqual({
        status: "skipped",
        reason: "hora_invalida",
      });
    }
  });

  it("en vivo, sin hora válida, el evento lleva la hora de recepción y nunca 1970", () => {
    const r = ok(
      mapWAMessage(conHora(waMessage({ id: "V1", message: { conversation: "hola" } }), 0), {
        ...ctxHistorial,
        origin: "realtime",
        recepcionMs: RECEPCION_MS,
      }),
    );
    expect(r.event.occurredAt).toBe(new Date(RECEPCION_MS).toISOString());
    expect(r.event.occurredAt.startsWith("1970")).toBe(false);
  });
});

describe("HistoryService: el mensaje sin hora válida se cuenta o se avisa, nunca se fecha en 1970 (D69)", () => {
  it("en historial no llega al núcleo, suma una incidencia y deja aviso con su id", async () => {
    const logger = fakeLogger();
    const h = makeHarness({ logger });
    h.service.captureSync(syncBatch({ messages: [conHora(waMessage({ id: "S1", message: { conversation: "hola" } }), 0)] }));
    await h.service.drain();

    expect(h.core.posted.find((e) => e.providerMessageId === "S1")).toBeUndefined();
    expect(h.service.incidenciasHoraInvalida()).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ messageId: "S1" }), "history.hora_invalida");
  });

  it("en vivo, el evento sin hora válida lleva la hora de recepción y deja aviso con su id; no cuenta como incidencia de historial", async () => {
    const logger = fakeLogger();
    const h = makeHarness({ logger });
    h.setNow(RECEPCION_MS);
    h.service.captureRealtime(conHora(waMessage({ id: "V2", message: { conversation: "hola" } }), 0));
    await h.service.drain();

    expect(h.core.posted.find((e) => e.providerMessageId === "V2")).toMatchObject({ occurredAt: new Date(RECEPCION_MS).toISOString() });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ messageId: "V2" }), "history.hora_invalida_en_vivo");
    expect(h.service.incidenciasHoraInvalida()).toBe(0);
  });
});
