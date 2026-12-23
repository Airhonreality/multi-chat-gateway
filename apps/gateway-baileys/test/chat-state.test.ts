import { afterEach, describe, expect, it, vi } from "vitest";
import type { HistoryChatStateRequest } from "@agency/contracts";
import { CoreClient, InfraError } from "../src/protocol";
import { CONTACT, makeHarness, syncBatch, waMessage } from "./helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const jidDe = (i: number) => `5215510${String(i).padStart(5, "0")}@s.whatsapp.net`;
/** Chats sin mensajes: quedan parciales sin ancla válida (DP6), así que su estado se comunica al núcleo. */
const chatsVacios = (n: number) => Array.from({ length: n }, (_, i) => ({ id: jidDe(i), name: null }));
const estadosDe = (lotes: HistoryChatStateRequest[][]) => lotes.flat();

describe("estado de importación por chat hacia el núcleo", () => {
  it("como máximo una petición en vuelo aunque lleguen 10 pushProgress concurrentes, y cada estado se envía una vez", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    // 50 chats sin historial: 50 estados pendientes de comunicar, que van en un solo lote.
    h.service.captureSync(syncBatch({ messages: [], chats: chatsVacios(50), isLatest: true }));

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
    h.core.postChatStates.mockImplementation(async (chats: HistoryChatStateRequest[]) => {
      await tardar();
      for (const chat of chats) estadosEnviados.push(chat.chatJid);
      return chats.map((chat) => ({ chatJid: chat.chatJid, updated: true }));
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
    expect(estadosDe(h.core.chatStateLotes)).toEqual([{ chatJid: CONTACT, state: "partial" }]);
  });

  it("los estados se envían en lotes de como máximo 100 chats: 250 chats salen en 3 peticiones (100, 100 y 50)", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [], chats: chatsVacios(250), isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    expect(h.core.postChatStates).toHaveBeenCalledTimes(3);
    expect(h.core.chatStateLotes.map((lote) => lote.length)).toEqual([100, 100, 50]);
    expect(new Set(estadosDe(h.core.chatStateLotes).map((e) => e.chatJid)).size).toBe(250);
  });

  it("si el núcleo responde updated:false, el estado se difiere: cuenta como sin_conversacion y no se reenvía en cada publicación", async () => {
    const h = makeHarness();
    h.core.postChatStates.mockResolvedValueOnce([{ chatJid: CONTACT, updated: false, motivo: "sin_conversacion" }]);
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    await h.service.pushProgress();
    expect(h.core.postChatStates).toHaveBeenCalledTimes(1);
    expect(h.store.counter("chat_state_sin_conversacion")).toBe(1);
  });

  it("un estado diferido se envía cuando el núcleo acepta un lote de mensajes de ese chat", async () => {
    const h = makeHarness();
    h.core.postChatStates.mockResolvedValueOnce([{ chatJid: CONTACT, updated: false, motivo: "sin_conversacion" }]);
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    expect(h.core.postChatStates).toHaveBeenCalledTimes(1);

    // Llega el primer mensaje del chat: el núcleo le crea la conversación y acepta el lote de mensajes.
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "PRIMERO", jid: CONTACT, message: { conversation: "hola" } })] }));
    await h.service.drain();
    expect(h.core.posted.some((e) => e.chatJid === CONTACT)).toBe(true);
    await h.service.pushProgress();

    expect(h.core.postChatStates).toHaveBeenCalledTimes(2);
    expect(h.core.chatStateLotes.at(-1)).toEqual([{ chatJid: CONTACT, state: "partial" }]);
  });

  it("una pasada de reconciliación aplicada reintenta los estados diferidos (el chat puede tener conversación ya)", async () => {
    const h = makeHarness();
    h.core.postChatStates.mockResolvedValueOnce([{ chatJid: CONTACT, updated: false, motivo: "sin_conversacion" }]);
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    expect(h.core.postChatStates).toHaveBeenCalledTimes(1);

    await h.service.reconcile("apply");
    await h.service.pushProgress();

    expect(h.core.postChatStates).toHaveBeenCalledTimes(2);
    expect(h.core.chatStateLotes.at(-1)).toEqual([{ chatJid: CONTACT, state: "partial" }]);
  });

  it("un estado igual al último que el núcleo aceptó no se reenvía, ni con una pasada de reconciliación", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    expect(h.core.postChatStates).toHaveBeenCalledTimes(1);

    // Resincronización idéntica y pasada de reconciliación: el estado no cambió, no se envía de nuevo.
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.reconcile("apply");
    await h.service.pushProgress();

    expect(h.core.postChatStates).toHaveBeenCalledTimes(1);
  });

  it("si el núcleo no responde, el estado queda pendiente y se reintenta cuando vence la espera de la publicación", async () => {
    const h = makeHarness();
    h.core.postChatStates.mockRejectedValueOnce(new Error("red caída"));
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    await h.service.pushProgress();
    // Tras el fallo, la publicación espera 1 s (primera ventana de reintento): no se llama al núcleo antes.
    await h.service.pushProgress();
    h.advance(1_000);
    await h.service.pushProgress();
    expect(h.core.postChatStates.mock.calls.filter((c) => (c[0] as HistoryChatStateRequest[]).some((e) => e.chatJid === CONTACT))).toHaveLength(2);
  });

  it("CoreClient: un solo chat va con el formato de siempre; varios van en { chats } y se devuelve un resultado por chat", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let respuesta: unknown = { updated: true };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(respuesta), { status: 200 });
      }),
    );
    const core = new CoreClient("http://localhost:50298", "gw", "secret");

    const uno = await core.postChatStates([{ chatJid: CONTACT, state: "complete" }]);
    expect(calls[0]?.url).toBe("http://localhost:50298/api/gateway/history/chat-state");
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ chatJid: CONTACT, state: "complete" });
    expect(uno).toEqual([{ chatJid: CONTACT, updated: true }]);

    respuesta = {
      results: [
        { chatJid: CONTACT, updated: true },
        { chatJid: "ausente@s.whatsapp.net", updated: false, motivo: "sin_conversacion" },
      ],
    };
    const varios = await core.postChatStates([
      { chatJid: CONTACT, state: "complete" },
      { chatJid: "ausente@s.whatsapp.net", state: "partial" },
    ]);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
      chats: [
        { chatJid: CONTACT, state: "complete" },
        { chatJid: "ausente@s.whatsapp.net", state: "partial" },
      ],
    });
    expect(varios).toEqual([
      { chatJid: CONTACT, updated: true },
      { chatJid: "ausente@s.whatsapp.net", updated: false, motivo: "sin_conversacion" },
    ]);
  });

  it("CoreClient: una respuesta de lote sin un resultado por chat falla (se reintenta); un lote de más de 100 no se envía", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 })),
    );
    const core = new CoreClient("http://localhost:50298", "gw", "secret");
    await expect(
      core.postChatStates([
        { chatJid: CONTACT, state: "complete" },
        { chatJid: "otro@s.whatsapp.net", state: "partial" },
      ]),
    ).rejects.toBeInstanceOf(InfraError);

    const demasiados = Array.from({ length: 101 }, (_, i) => ({ chatJid: jidDe(i), state: "partial" as const }));
    await expect(core.postChatStates(demasiados)).rejects.toBeInstanceOf(InfraError);
  });
});
