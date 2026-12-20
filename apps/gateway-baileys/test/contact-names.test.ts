import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { contactNamesOf } from "../src/history/contact-names";
import { Gateway } from "../src/gateway";
import type { BaileysClient, IncomingMessage } from "../src/socket";
import { HistoryStore } from "../src/history/store";
import { CONTACT, makeHarness, syncBatch, waMessage } from "./helpers";

/**
 * Momento de recepción de la prueba (unidad 2d, D64): la marca de un nombre que llega sin tiempo propio. Es el reloj por
 * defecto de makeHarness.
 */
const RECIBIDO = 1_750_000_000_000;

describe("contactNamesOf: nombres que emite Baileys", () => {
  it("prefiere el nombre de la agenda y cae al pushName; omite lo que no tiene nombre", () => {
    expect(
      contactNamesOf(
        [
          { id: "5215512345678@s.whatsapp.net", name: "Ana agenda", notify: "Ana wa" },
          { id: "123@lid", notify: "Beto" },
          { id: "456@lid", name: "   ", notify: null },
          { id: "789@lid" },
        ],
        RECIBIDO,
      ),
    ).toEqual([
      { jid: "5215512345678@s.whatsapp.net", name: "Ana agenda", source: "address_book", marca: RECIBIDO },
      { jid: "123@lid", name: "Beto", source: "push_name", marca: RECIBIDO },
    ]);
  });
});

describe("contactNamesOf: la marca '(sin nombre)' no es nombre", () => {
  it("ni de agenda ni de pushName se emite como nombre", () => {
    expect(
      contactNamesOf(
        [
          { id: "573126314409@s.whatsapp.net", name: "(sin nombre)" },
          { id: "280293961420929@lid", name: "  ", notify: "(sin nombre)" },
        ],
        RECIBIDO,
      ),
    ).toEqual([]);
  });
});

describe("contactNamesOf: un handle o un número nunca es nombre", () => {
  it("descarta el handle '@x' de la agenda y usa el pushName", () => {
    expect(contactNamesOf([{ id: "123@lid", name: "@x", notify: "Nombre" }], RECIBIDO)).toEqual([
      { jid: "123@lid", name: "Nombre", source: "push_name", marca: RECIBIDO },
    ]);
  });

  it("descarta un identificador numérico como nombre de agenda", () => {
    expect(contactNamesOf([{ id: CONTACT, name: "5215512345678" }], RECIBIDO)).toEqual([]);
    expect(contactNamesOf([{ id: CONTACT, name: "+52 55 1234 5678", notify: "Ana" }], RECIBIDO)).toEqual([
      { jid: CONTACT, name: "Ana", source: "push_name", marca: RECIBIDO },
    ]);
  });

  it("un handle sin pushName válido no produce ningún nombre", () => {
    expect(contactNamesOf([{ id: "123@lid", name: "@x", notify: "@y" }], RECIBIDO)).toEqual([]);
  });
});

describe("HistoryStore: nombres por JID", () => {
  it("un handle guardado como agenda no bloquea el pushName real", () => {
    const store = new HistoryStore(":memory:");
    store.upsertNames([{ jid: CONTACT, name: "@ana", source: "address_book", marca: 1 }], 1);
    expect(store.getName(CONTACT)).toBeNull();
    store.upsertNames([{ jid: CONTACT, name: "Ana wa", source: "push_name", marca: 2 }], 2);
    expect(store.getName(CONTACT)).toEqual({ name: "Ana wa", source: "push_name", rango: 1, marca: 2 });
    store.close();
  });

  it("un handle ya guardado por una versión anterior no se devuelve y el pushName lo sustituye", () => {
    const store = new HistoryStore(":memory:");
    (store as unknown as { db: DatabaseSync }).db
      .prepare("INSERT INTO history_names (jid, name, source, updated_at) VALUES (?, ?, 'address_book', 1)")
      .run(CONTACT, "@ana");
    expect(store.getName(CONTACT)).toBeNull();
    store.upsertNames([{ jid: CONTACT, name: "Ana wa", source: "push_name", marca: 2 }], 2);
    expect(store.getName(CONTACT)).toEqual({ name: "Ana wa", source: "push_name", rango: 1, marca: 2 });
    store.close();
  });
});

describe("HistoryStore: nombres por JID (agenda y pushName)", () => {
  it("guarda el nombre sin crear chat y la agenda sustituye al pushName, nunca al revés", () => {
    const store = new HistoryStore(":memory:");
    store.upsertNames([{ jid: CONTACT, name: "Ana wa", source: "push_name", marca: 1 }], 1);
    expect(store.getChat(CONTACT)).toBeNull();
    expect(store.getName(CONTACT)).toEqual({ name: "Ana wa", source: "push_name", rango: 1, marca: 1 });
    store.upsertNames([{ jid: CONTACT, name: "Ana agenda", source: "address_book", marca: 2 }], 2);
    store.upsertNames([{ jid: CONTACT, name: "Otro wa", source: "push_name", marca: 3 }], 3);
    expect(store.getName(CONTACT)).toEqual({ name: "Ana agenda", source: "address_book", rango: 3, marca: 2 });
    store.close();
  });
});

describe("HistoryService: nombre de chat desde los contactos", () => {
  it("un mensaje de un chat sin nombre usa el nombre de agenda recibido por contactos", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: CONTACT, name: "Ana agenda", source: "address_book", marca: RECIBIDO }]);
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "N1", message: { conversation: "hola" } })] }));
    await h.service.drain();
    expect(h.core.posted.find((e) => e.providerMessageId === "N1")).toMatchObject({ chatDisplayName: "Ana agenda" });
  });

  it("sin nombre de agenda usa el pushName; sin ningún nombre no inventa uno", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: CONTACT, name: "Ana wa", source: "push_name", marca: RECIBIDO }]);
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "N2", message: { conversation: "hola" } })] }));
    await h.service.drain();
    expect(h.core.posted.find((e) => e.providerMessageId === "N2")).toMatchObject({ chatDisplayName: "Ana wa" });

    const otro = makeHarness();
    otro.service.captureSync(syncBatch({ messages: [waMessage({ id: "N3", jid: "999@lid", message: { conversation: "x" } })] }));
    await otro.service.drain();
    expect(otro.core.posted.find((e) => e.providerMessageId === "N3")?.chatDisplayName).toBeNull();
  });
});

describe("HistoryService: el nombre del chat sigue agenda > nombre de chat > pushName (DP2)", () => {
  it("con agenda gana la agenda; sin agenda gana el nombre de chat al pushName", async () => {
    const conAgenda = makeHarness();
    conAgenda.service.captureContacts([{ jid: CONTACT, name: "Ana agenda", source: "address_book", marca: RECIBIDO }]);
    conAgenda.service.captureSync(
      syncBatch({
        chats: [{ id: CONTACT, name: "Ana chat" }],
        messages: [waMessage({ id: "R1", pushName: "Ana wa", message: { conversation: "hola" } })],
      }),
    );
    await conAgenda.service.drain();
    expect(conAgenda.core.posted.find((e) => e.providerMessageId === "R1")).toMatchObject({ chatDisplayName: "Ana agenda" });

    const sinAgenda = makeHarness();
    sinAgenda.service.captureSync(
      syncBatch({
        chats: [{ id: CONTACT, name: "Ana chat" }],
        messages: [waMessage({ id: "R2", pushName: "Ana wa", message: { conversation: "hola" } })],
      }),
    );
    await sinAgenda.service.drain();
    expect(sinAgenda.core.posted.find((e) => e.providerMessageId === "R2")).toMatchObject({ chatDisplayName: "Ana chat" });
  });
});

describe("HistoryService: handles y JID nunca son nombre en los eventos", () => {
  it("un handle en el nombre del chat no llega al núcleo; el pushName del mensaje sí; sin nombre no se usa el JID", async () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        chats: [{ id: CONTACT, name: "@ana" }],
        messages: [
          waMessage({ id: "H1", pushName: "Ana wa", message: { conversation: "hola" } }),
          waMessage({ id: "H3", pushName: "@ana", message: { conversation: "otro" } }),
        ],
      }),
    );
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "H2", jid: "999@lid", message: { conversation: "x" } })] }));
    await h.service.drain();

    // Unidad 2e (D72): el pushName del mensaje es una observación de rango 1 de su contacto, con la hora del mensaje. Sin
    // agenda ni nombre de chat válido, ese pushName nombra el chat. El handle "@ana" (nombre de chat, rango 2) no llega.
    const HORA_DEL_MENSAJE_MS = (1_750_000_000 - 3_600) * 1000; // hora por defecto de waMessage (helpers.ts)
    const h1 = h.core.posted.find((e) => e.providerMessageId === "H1");
    expect(h1).toMatchObject({
      chatDisplayName: "Ana wa",
      chatDisplayNameRango: 1,
      chatDisplayNameMarca: HORA_DEL_MENSAJE_MS,
      senderDisplayName: "Ana wa",
    });
    expect(h1?.chatDisplayNameRango).not.toBe(2);
    expect(h.core.posted.find((e) => e.providerMessageId === "H3")?.senderDisplayName).toBeNull();
    const h2 = h.core.posted.find((e) => e.providerMessageId === "H2");
    expect(h2).toMatchObject({ chatDisplayName: null, senderDisplayName: null });
    expect(JSON.stringify(h.core.posted)).not.toContain('"chatDisplayName":"999@lid"');
  });
});

describe("entrada en vivo: el nombre del contacto no es un handle", () => {
  it("un pushName que es handle no llega como contactDisplayName; un pushName real sí", async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const core = { postInbound: vi.fn().mockResolvedValue(undefined), postHealth: vi.fn().mockResolvedValue(undefined) };
    const client = { handlers: {} as Record<string, unknown>, isConnected: false, qrCode: "", isStopping: false };
    new Gateway(
      { organizationId: "org-1", channelId: "ch-1" } as never,
      logger as never,
      client as unknown as BaileysClient,
      core as never,
      {} as never,
      // Historial sin nombres guardados: el nombre del evento lo decide el pushName (unidad 2c).
      { nombreGuardado: () => null } as never,
    );
    const onMessage = client.handlers.onMessage as (m: IncomingMessage) => void;
    const mensaje = (id: string, pushName: string): IncomingMessage => ({
      jid: "5215512345678@s.whatsapp.net",
      text: "hola",
      id,
      timestamp: 1_800_000_000,
      pushName,
      fromMe: false,
    });

    onMessage(mensaje("W1", "@ana"));
    onMessage(mensaje("W2", "Ana wa"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const porId = (id: string) => core.postInbound.mock.calls.map((c) => c[0] as { providerMessageId: string; contactDisplayName: string | null }).find((e) => e.providerMessageId === id);
    expect(porId("W1")?.contactDisplayName).toBeNull();
    expect(porId("W2")?.contactDisplayName).toBe("Ana wa");
  });
});
