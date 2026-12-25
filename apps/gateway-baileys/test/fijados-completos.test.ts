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
