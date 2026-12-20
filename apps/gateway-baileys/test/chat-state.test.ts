import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/protocol";
import { CONTACT, makeHarness, syncBatch } from "./helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("estado de importación por chat hacia el núcleo", () => {
  it("como máximo una petición en vuelo aunque lleguen 10 pushProgress concurrentes, y cada estado se envía una vez", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    // 50 chats sin historial que quedan completos: 50 estados pendientes de comunicar.
    const chats = Array.from({ length: 50 }, (_, i) => ({ id: `5215510${String(i).padStart(5, "0")}@s.whatsapp.net`, name: null }));
    h.service.captureSync(syncBatch({ messages: [], chats, isLatest: true }));

    // Servidor simulado: cada petición tarda 4 s y se cuentan las que están en vuelo a la vez.
    let enVuelo = 0;
    let maxEnVuelo = 0;
    let progresos = 0;
    const estadosEnviados: string[] = [];
    const tardar = async () => {
      enVuelo += 1;
      maxEnVuelo = Math.max(maxEnVuelo, enVuelo);
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      enVuelo -= 1;
    };
    h.core.postProgress.mockImplementation(async () => {
      progresos += 1;
      await tardar();
    });
    h.core.postChatState.mockImplementation(async (jid: string) => {
      await tardar();
      estadosEnviados.push(jid);
    });

    const llamadas = Array.from({ length: 10 }, () => h.service.pushProgress());
    await vi.advanceTimersByTimeAsync(600_000);
    await Promise.all(llamadas);

    expect(maxEnVuelo).toBe(1);
    expect(estadosEnviados).toHaveLength(50);
    expect(new Set(estadosEnviados).size).toBe(50);
    expect(progresos).toBeLessThanOrEqual(2);
  });

  it("un chat sin mensajes conocidos queda partial (sin ancla válida) y se informa al núcleo con su JID", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    // Sin mensaje recibido con hora válida no hay ancla: partial y no complete (DP6, D50).
    expect(h.core.postChatState).toHaveBeenCalledWith(CONTACT, "partial");
  });

  it("si el núcleo responde updated:false, el estado se cuenta como sin_conversacion y no se reintenta", async () => {
    const h = makeHarness();
    h.core.postChatState.mockResolvedValueOnce({ updated: false, motivo: "sin_conversacion" });
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    await h.service.pushProgress();
    expect(h.core.postChatState).toHaveBeenCalledTimes(1);
    expect(h.store.counter("chat_state_sin_conversacion")).toBe(1);
  });

  it("una pasada de reconciliación aplicada reenvía los estados de los chats parciales (el núcleo pudo rechazar uno)", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    expect(h.core.postChatState).toHaveBeenCalledTimes(1);

    h.core.postChatState.mockClear();
    await h.service.reconcile("apply");
    await h.service.pushProgress();

    expect(h.core.postChatState).toHaveBeenCalledWith(CONTACT, "partial");
  });

  it("si el núcleo no responde, el estado queda pendiente y se reintenta en la siguiente publicación", async () => {
    const h = makeHarness();
    h.core.postChatState.mockRejectedValueOnce(new Error("red caída"));
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    await h.service.pushProgress();
    expect(h.core.postChatState.mock.calls.filter((c) => c[0] === CONTACT && c[1] === "partial")).toHaveLength(2);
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
