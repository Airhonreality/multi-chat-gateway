import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/protocol";
import { CONTACT, makeHarness, syncBatch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

describe("estado de importación por chat hacia el núcleo", () => {
  it("un chat sin mensajes conocidos que se completa se informa al núcleo con su JID", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    expect(h.core.postChatState).toHaveBeenCalledWith(CONTACT, "complete");
  });

  it("si el núcleo no responde, el estado queda pendiente y se reintenta en la siguiente publicación", async () => {
    const h = makeHarness();
    h.core.postChatState.mockRejectedValueOnce(new Error("red caída"));
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    await h.service.pushProgress();
    expect(h.core.postChatState.mock.calls.filter((c) => c[0] === CONTACT && c[1] === "complete")).toHaveLength(2);
  });

  it("CoreClient envía { chatJid, state } firmado a la ruta de estado de chat", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ updated: true }), { status: 200 });
    }));
    const core = new CoreClient("http://localhost:50298", "gw", "secret");
    await core.postChatState(CONTACT, "complete");
    expect(calls[0]?.url).toBe("http://localhost:50298/api/gateway/history/chat-state");
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ chatJid: CONTACT, state: "complete" });
  });
});
