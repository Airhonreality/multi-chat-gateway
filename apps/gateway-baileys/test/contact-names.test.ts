import { describe, expect, it } from "vitest";
import { contactNamesOf } from "../src/history/contact-names";
import { HistoryStore } from "../src/history/store";
import { CONTACT, makeHarness, syncBatch, waMessage } from "./helpers";

describe("contactNamesOf: nombres que emite Baileys", () => {
  it("prefiere el nombre de la agenda y cae al pushName; omite lo que no tiene nombre", () => {
    expect(
      contactNamesOf([
        { id: "5215512345678@s.whatsapp.net", name: "Ana agenda", notify: "Ana wa" },
        { id: "123@lid", notify: "Beto" },
        { id: "456@lid", name: "   ", notify: null },
        { id: "789@lid" },
      ]),
    ).toEqual([
      { jid: "5215512345678@s.whatsapp.net", name: "Ana agenda", source: "address_book" },
      { jid: "123@lid", name: "Beto", source: "push_name" },
    ]);
  });
});

describe("HistoryStore: nombres por JID", () => {
  it("guarda el nombre sin crear chat y la agenda sustituye al pushName, nunca al revés", () => {
    const store = new HistoryStore(":memory:");
    store.upsertNames([{ jid: CONTACT, name: "Ana wa", source: "push_name" }], 1);
    expect(store.getChat(CONTACT)).toBeNull();
    expect(store.getName(CONTACT)).toEqual({ name: "Ana wa", source: "push_name" });
    store.upsertNames([{ jid: CONTACT, name: "Ana agenda", source: "address_book" }], 2);
    store.upsertNames([{ jid: CONTACT, name: "Otro wa", source: "push_name" }], 3);
    expect(store.getName(CONTACT)).toEqual({ name: "Ana agenda", source: "address_book" });
    store.close();
  });
});

describe("HistoryService: nombre de chat desde los contactos", () => {
  it("un mensaje de un chat sin nombre usa el nombre de agenda recibido por contactos", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: CONTACT, name: "Ana agenda", source: "address_book" }]);
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "N1", message: { conversation: "hola" } })] }));
    await h.service.drain();
    expect(h.core.posted.find((e) => e.providerMessageId === "N1")).toMatchObject({ chatDisplayName: "Ana agenda" });
  });

  it("sin nombre de agenda usa el pushName; sin ningún nombre no inventa uno", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: CONTACT, name: "Ana wa", source: "push_name" }]);
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "N2", message: { conversation: "hola" } })] }));
    await h.service.drain();
    expect(h.core.posted.find((e) => e.providerMessageId === "N2")).toMatchObject({ chatDisplayName: "Ana wa" });

    const otro = makeHarness();
    otro.service.captureSync(syncBatch({ messages: [waMessage({ id: "N3", jid: "999@lid", message: { conversation: "x" } })] }));
    await otro.service.drain();
    expect(otro.core.posted.find((e) => e.providerMessageId === "N3")?.chatDisplayName).toBeNull();
  });
});
