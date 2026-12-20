import { afterEach, describe, expect, it, vi } from "vitest";
import { loadHistoryConfig } from "../src/config";
import { mapWAMessage } from "../src/history/mapper";
import { segundosDeMensaje } from "../src/message-time";
import { CONTACT, makeHarness, syncBatch, waMessage } from "./helpers";

const AHORA_S = 1_750_000_000;
const AHORA_MS = AHORA_S * 1_000;

afterEach(() => {
  vi.useRealTimers();
});

describe("unidad del cursor: segundos, sin configuración", () => {
  it("la unidad del cursor es segundos sin depender de la configuración", () => {
    // GATEWAY_HISTORY_CURSOR_UNIT no tenía efecto (el servicio fijaba "s"); la opción se quita, no se finge.
    const previo = process.env.GATEWAY_HISTORY_CURSOR_UNIT;
    process.env.GATEWAY_HISTORY_CURSOR_UNIT = "ms";
    try {
      expect(loadHistoryConfig()).not.toHaveProperty("cursorUnit");
    } finally {
      if (previo === undefined) delete process.env.GATEWAY_HISTORY_CURSOR_UNIT;
      else process.env.GATEWAY_HISTORY_CURSOR_UNIT = previo;
    }
  });

  it("fetchOlder recibe el cursor en segundos, igual que la marca del ancla (guarda)", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(waMessage({ id: "ANCLA", seconds: AHORA_S - 3_600, message: { conversation: "hola" } }));
    h.net.fetchOlder.mockImplementation(async () => {
      const sid = "sid-guarda";
      setImmediate(() => h.service.captureSync(syncBatch({ messages: [], onDemandSessionId: sid })));
      return sid;
    });

    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.net.fetchOlder.mock.calls[0]?.[1]).toBe(AHORA_S - 3_600);
    expect(h.store.getChat(CONTACT)?.oldestTs).toBe(AHORA_S - 3_600);
  });
});

describe("rango de la marca: conversor único de hora de mensaje", () => {
  it("una marca en milisegundos no es una hora válida", () => {
    expect(segundosDeMensaje(AHORA_MS)).toBeNull();
  });

  it("el rango es [1.000.000.000, 4.102.444.800): acepta sus extremos inclusivo y exclusivo, y rechaza lo que cae fuera", () => {
    expect(segundosDeMensaje(1_000_000_000)).toBe(1_000_000_000);
    expect(segundosDeMensaje(4_102_444_799)).toBe(4_102_444_799);
    expect(segundosDeMensaje(999_999_999)).toBeNull();
    expect(segundosDeMensaje(4_102_444_800)).toBeNull();
  });

  it("rechaza lo que no es un entero positivo o no es número", () => {
    for (const valor of [0, -1, AHORA_S + 0.5, Number.NaN, "abc", "", null, undefined]) {
      expect(segundosDeMensaje(valor)).toBeNull();
    }
  });

  it("el rango es fijo: no depende del reloj del proceso (guarda)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2001-01-01T00:00:00Z"));
    expect(segundosDeMensaje(AHORA_S)).toBe(AHORA_S);
    vi.setSystemTime(new Date("2090-01-01T00:00:00Z"));
    expect(segundosDeMensaje(AHORA_S)).toBe(AHORA_S);
  });
});

describe("una marca fuera de rango no mueve el cursor", () => {
  it("en vivo: un mensaje con marca en milisegundos no ancla el chat; su hora es la de recepción", () => {
    const h = makeHarness();
    h.service.captureRealtime(waMessage({ id: "MS-VIVO", seconds: AHORA_MS, message: { conversation: "x" } }));

    expect(h.store.getChat(CONTACT)?.oldestKey ?? null).toBeNull();
    expect(h.store.getChat(CONTACT)?.oldestTs ?? null).toBeNull();
  });

  it("en historial: un mensaje con marca en milisegundos se omite como hora inválida y no mueve el cursor", () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "MS-HIST", seconds: AHORA_MS, message: { conversation: "x" } })], chats: [{ id: CONTACT, name: "Ana" }], isLatest: true }),
    );

    expect(h.store.getChat(CONTACT)?.oldestKey ?? null).toBeNull();
    expect(h.service.incidenciasHoraInvalida()).toBe(1);
  });

  it("el mapper omite como hora_invalida un mensaje de historial con marca fuera de rango", () => {
    const ctx = { organizationId: "org", channelId: "ch", origin: "history" as const, chatName: () => null };
    const resultado = mapWAMessage(waMessage({ id: "MS-MAPPER", seconds: AHORA_MS, message: { conversation: "x" } }), ctx);

    expect(resultado).toEqual({ status: "skipped", reason: "hora_invalida" });
  });
});
