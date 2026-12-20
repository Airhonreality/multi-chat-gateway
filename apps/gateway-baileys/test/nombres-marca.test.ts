import { describe, expect, it, vi } from "vitest";
import type { ContactName } from "../src/history/contact-names";
import { HistoryStore } from "../src/history/store";
import { CONTACT, fakeLogger, makeHarness, syncBatch, waMessage } from "./helpers";

/**
 * Unidad 2d (D69, alcance 2 y 3): la marca de cada nombre es la marca de su evento (DP2), no el reloj de la tienda; el
 * reloj solo fija updated_at. Así el resultado no depende del orden de llegada ni del reloj del proceso. Si la tienda
 * falla al guardar un nombre, el mensaje sigue su curso y queda un aviso.
 */

/** Marca de evento sintética en ms (T2) y otra anterior (T1 < T2). T2 parte del dato real de la captura. */
const T2 = 1_797_718_550_000;
const T1 = T2 - 60_000;
/** Reloj de la tienda en la prueba (c): muy posterior a las marcas, para que cualquier fuga del reloj se vea. */
const AHORA_2030 = Date.UTC(2030, 0, 1);

const nombre = (name: string, marca: number, source: ContactName["source"] = "push_name"): ContactName => ({
  jid: CONTACT,
  name,
  source,
  marca,
});

describe("history_names: la marca es la del evento, no la del reloj (D69, unidad 2d)", () => {
  it("(c) la marca guardada es la de la entrada aunque la tienda tenga otro reloj", () => {
    const store = new HistoryStore(":memory:");
    store.upsertNames([nombre("Nombre Sintetico", T2)], AHORA_2030);

    expect(store.getName(CONTACT)).toEqual({ name: "Nombre Sintetico", source: "push_name", rango: 1, marca: T2 });
    store.close();
  });

  it("(c2) por el servicio, captureContacts pasa la marca de la entrada y no usa su reloj", () => {
    const h = makeHarness();
    h.setNow(AHORA_2030);
    h.service.captureContacts([nombre("Nombre Sintetico", T2)]);

    expect(h.store.getName(CONTACT)?.marca).toBe(T2);
  });

  it("(d) dos pushName del mismo contacto: gana la marca del evento más reciente en ambos órdenes de llegada", () => {
    // Llegan primero el evento T2 y después el T1 (más antiguo). El reloj de recepción crece en orden de llegada (100, 200).
    const uno = new HistoryStore(":memory:");
    uno.upsertNames([nombre("Nombre A", T2)], 100);
    uno.upsertNames([nombre("Nombre Z", T1)], 200);
    // Llegada inversa: primero T1 y después T2.
    const dos = new HistoryStore(":memory:");
    dos.upsertNames([nombre("Nombre Z", T1)], 100);
    dos.upsertNames([nombre("Nombre A", T2)], 200);

    expect(uno.getName(CONTACT)).toMatchObject({ name: "Nombre A", marca: T2 });
    expect(dos.getName(CONTACT)).toMatchObject({ name: "Nombre A", marca: T2 });
    uno.close();
    dos.close();
  });

  it("(e) replay: las mismas entradas con dos relojes distintos dan las mismas marcas, los mismos nombres y los mismos eventos", async () => {
    const entradas: ContactName[] = [
      { jid: CONTACT, name: "Nombre Agenda", source: "address_book", marca: T1 },
      { jid: CONTACT, name: "Nombre Push", source: "push_name", marca: T2 },
    ];
    const lote = syncBatch({ messages: [waMessage({ id: "E1", seconds: 1_797_718_550, message: { conversation: "hola" } })] });

    const uno = makeHarness();
    uno.setNow(1_750_000_000_000);
    const dos = makeHarness();
    dos.setNow(1_900_000_000_000);
    for (const h of [uno, dos]) {
      h.service.captureContacts(entradas);
      h.service.captureSync(lote);
      await h.service.drain();
    }

    expect(uno.store.getName(CONTACT)).toEqual(dos.store.getName(CONTACT));
    expect(uno.store.getName(CONTACT)).toMatchObject({ name: "Nombre Agenda", marca: T1 });
    expect(uno.core.posted.find((e) => e.providerMessageId === "E1")).toEqual(dos.core.posted.find((e) => e.providerMessageId === "E1"));
  });
});

describe("la tienda falla al guardar nombres: el mensaje sigue y queda aviso (D69, alcance 3)", () => {
  it("(f1) si falla el guardado de nombres del lote, los mensajes llegan igual y el aviso queda en el log", async () => {
    const logger = fakeLogger();
    const h = makeHarness({ logger });
    vi.spyOn(h.store, "upsertNames").mockImplementation(() => {
      throw new Error("tienda caida");
    });
    const lote = { ...syncBatch({ messages: [waMessage({ id: "F1", message: { conversation: "hola" } })] }), contacts: [nombre("Nombre Sintetico", T2)] };

    expect(() => h.service.captureSync(lote)).not.toThrow();
    await h.service.drain();

    expect(h.core.posted.find((e) => e.providerMessageId === "F1")).toBeDefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("tienda caida") }), "history.names_store_failed");
  });

  it("(f2) si falla el guardado del nombre de chat en vivo, el mensaje sale igual y queda aviso", async () => {
    const logger = fakeLogger();
    const h = makeHarness({ logger });
    vi.spyOn(h.store, "ensureChat").mockImplementation(() => {
      throw new Error("tienda caida");
    });

    expect(() => h.service.captureRealtime(waMessage({ id: "F2", message: { conversation: "hola" } }))).not.toThrow();
    await h.service.drain();

    expect(h.core.posted.find((e) => e.providerMessageId === "F2")).toBeDefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("tienda caida") }), "history.chat_name_store_failed");
  });
});
