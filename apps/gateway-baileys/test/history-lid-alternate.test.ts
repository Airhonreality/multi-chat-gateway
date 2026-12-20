import { describe, expect, it } from "vitest";
import { makeHarness, syncBatch, waMessage, BASE_SEGUNDOS_PRUEBA } from "./helpers";

/**
 * El historial debe llevar el número (alternateContactId en el núcleo: chatAlternateJid) de un chat @lid
 * cuando el almacén de mapeos de Baileys lo conoce, sin depender de GATEWAY_HISTORY_PREFER_PN.
 */
const LID = "280293961420929@lid";
const PN = "573126314409@s.whatsapp.net";

describe("historial: chat @lid con número conocido", () => {
  it("el evento de historial lleva chatAlternateJid con el número del mapeo", async () => {
    const h = makeHarness();
    h.net.resolvePn.mockResolvedValue(PN);
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "H1", jid: LID, seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } })], chats: [{ id: LID, name: "Ana" }] }),
    );
    await h.service.drain();

    expect(h.net.resolvePn).toHaveBeenCalledWith(LID);
    expect(h.core.posted).toHaveLength(1);
    expect(h.core.posted[0]).toMatchObject({ chatJid: LID, chatAlternateJid: PN, providerMessageId: "H1" });
  });

  it("sin mapeo el evento queda como antes (chatAlternateJid null)", async () => {
    const h = makeHarness();
    h.net.resolvePn.mockResolvedValue(null);
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "H2", jid: LID, seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } })], chats: [{ id: LID, name: "Ana" }] }),
    );
    await h.service.drain();

    expect(h.core.posted).toHaveLength(1);
    expect(h.core.posted[0]?.chatAlternateJid ?? null).toBeNull();
  });

  it("un alias ya presente en el mensaje (remoteJidAlt) no se sustituye", async () => {
    const h = makeHarness();
    h.net.resolvePn.mockResolvedValue("otro@s.whatsapp.net");
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "H3", jid: LID, remoteJidAlt: PN, seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } })], chats: [{ id: LID, name: "Ana" }] }),
    );
    await h.service.drain();

    expect(h.core.posted[0]).toMatchObject({ chatAlternateJid: PN });
  });

  it("un chat de número normal no consulta resolvePn", async () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "H4", jid: PN, seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } })], chats: [{ id: PN, name: "Ana" }] }),
    );
    await h.service.drain();

    expect(h.net.resolvePn).not.toHaveBeenCalled();
    expect(h.core.posted[0]?.chatAlternateJid ?? null).toBeNull();
  });
});

describe("historial: nombre de un chat @lid con número conocido", () => {
  it("sin nombre de chat, el evento toma el nombre que el número tiene en la agenda", async () => {
    const h = makeHarness();
    h.net.resolvePn.mockResolvedValue(PN);
    h.service.captureContacts([{ jid: PN, name: "Ana agenda", source: "address_book", marca: 1_750_000_000_000 }]);
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "H5", jid: LID, seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } })], chats: [{ id: LID, name: null }] }),
    );
    await h.service.drain();

    expect(h.core.posted[0]).toMatchObject({ chatAlternateJid: PN, chatDisplayName: "Ana agenda" });
  });

  it("el nombre propio del chat @lid no se sustituye por el del número", async () => {
    const h = makeHarness();
    h.net.resolvePn.mockResolvedValue(PN);
    h.service.captureContacts([{ jid: PN, name: "Ana agenda", source: "address_book", marca: 1_750_000_000_000 }]);
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "H6", jid: LID, seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } })], chats: [{ id: LID, name: "Ana chat" }] }),
    );
    await h.service.drain();

    expect(h.core.posted[0]).toMatchObject({ chatDisplayName: "Ana chat" });
  });
});
