import { afterEach, describe, expect, it, vi } from "vitest";
import { CHANNEL, ORG, makeHarness } from "./helpers";

/*
 * R3 (gateway): la lista completa de fijados que llega tras una instantánea completa se envía al núcleo con el canal y la
 * organización del gateway. Los @lid se envían también como número (cuando se conoce) y como id original, para que el
 * núcleo no desfije un chat guardado por uno de los dos. Si el núcleo falla, el envío lanza para que el intento se repita.
 */

const LID = "123456789@lid";
const PN = "5215510000009@s.whatsapp.net";
const A = "5215510000001@s.whatsapp.net";

afterEach(() => {
  vi.useRealTimers();
});

describe("envío de la lista completa de fijados (R3)", () => {
  it("envía la lista con el canal y la organización del gateway, y los @lid también como número", async () => {
    const h = makeHarness();
    h.net.resolvePn.mockImplementation(async (jid: string) => (jid === LID ? PN : null));

    await h.service.enviarFijadosCompletos([A, LID]);

    expect(h.core.postWaPinsSnapshot).toHaveBeenCalledTimes(1);
    const enviado = h.core.postWaPinsSnapshot.mock.calls[0]![0] as {
      organizationId: string;
      channelId: string;
      provider: string;
      pinnedChatJids: string[];
    };
    expect(enviado).toMatchObject({ organizationId: ORG, channelId: CHANNEL, provider: "baileys-gateway" });
    expect([...enviado.pinnedChatJids].sort()).toEqual([A, LID, PN].sort());
  });

  it("una lista vacía se envía tal cual: WhatsApp no tiene ningún fijado", async () => {
    const h = makeHarness();
    await h.service.enviarFijadosCompletos([]);
    expect(h.core.postWaPinsSnapshot).toHaveBeenCalledWith(expect.objectContaining({ pinnedChatJids: [] }));
  });

  it("si el núcleo falla, el envío lanza para que la resincronización se reintente", async () => {
    const h = makeHarness();
    h.core.postWaPinsSnapshot.mockRejectedValueOnce(new Error("núcleo 503"));
    await expect(h.service.enviarFijadosCompletos([A])).rejects.toThrow("núcleo 503");
  });
});

describe("envío de fijados: el @lid se envía siempre, con su número si el almacén lo conoce (ronda 2026-12-25)", () => {
  it("un @lid sin número conocido se envía tal cual, sin consultar al núcleo", async () => {
    const h = makeHarness();
    h.net.resolvePn.mockImplementation(async () => null);

    await h.service.enviarFijadosCompletos([LID]);

    expect(h.core.postWaPinsSnapshot).toHaveBeenCalledWith(expect.objectContaining({ pinnedChatJids: [LID] }));
  });

  it("si la consulta al almacén falla, el @lid se envía tal cual y el envío no se cae", async () => {
    const h = makeHarness();
    h.net.resolvePn.mockRejectedValueOnce(new Error("almacén no disponible"));

    await h.service.enviarFijadosCompletos([LID]);

    expect(h.core.postWaPinsSnapshot).toHaveBeenCalledWith(expect.objectContaining({ pinnedChatJids: [LID] }));
  });

  it("un @lid con número conocido se envía también con su número, para que el núcleo lo reconozca", async () => {
    const h = makeHarness();
    h.net.resolvePn.mockImplementation(async (jid: string) => (jid === LID ? PN : null));

    await h.service.enviarFijadosCompletos([LID]);

    const enviado = h.core.postWaPinsSnapshot.mock.calls[0]![0] as { pinnedChatJids: string[] };
    expect([...enviado.pinnedChatJids].sort()).toEqual([LID, PN].sort());
  });
});
