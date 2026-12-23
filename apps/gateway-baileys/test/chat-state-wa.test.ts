import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryChatState } from "@agency/contracts";
import { BASE_SEGUNDOS_PRUEBA, CHANNEL, ORG, makeHarness, syncBatch, waMessage } from "./helpers";

/*
 * H5 (gateway): el servicio de historial lleva el estado de los chats (fijado, archivado, última actividad) al núcleo,
 * aparte de los mensajes, sin depender de que el historial esté encendido, y reintenta si el núcleo no responde.
 */

const A = "5215510000001@s.whatsapp.net";
const B = "5215510000002@s.whatsapp.net";
const PIN_MS = 1_750_000_000_000;

afterEach(() => {
  vi.useRealTimers();
});

describe("estado de chats de WhatsApp hacia el núcleo (H5)", () => {
  it("un lote de historial con fijados y archivados llega al núcleo en el contrato, con las unidades correctas", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        messages: [],
        isLatest: true,
        chats: [
          { id: A, name: "A", pinned: PIN_MS, archived: false, conversationTimestamp: BASE_SEGUNDOS_PRUEBA + 10 },
          { id: B, name: "B", archived: true },
        ],
      }),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    const enviados = h.core.waChatStates.flat();
    const a = enviados.find((e) => e.chatJid === A)!;
    const b = enviados.find((e) => e.chatJid === B)!;
    expect(a).toMatchObject({
      organizationId: ORG,
      channelId: CHANNEL,
      pinnedAt: new Date(PIN_MS).toISOString(),
      archived: false,
      waConversationAt: new Date((BASE_SEGUNDOS_PRUEBA + 10) * 1000).toISOString(),
    });
    expect(b).toMatchObject({ archived: true, pinnedAt: null });
    for (const estado of enviados) expect(HistoryChatState.safeParse(estado).success).toBe(true);
  });

  it("con el historial apagado el estado de los chats se guarda igual", async () => {
    vi.useFakeTimers();
    const h = makeHarness({ config: { enabled: false } });
    h.service.captureSync(syncBatch({ messages: [], isLatest: true, chats: [{ id: A, name: "A", archived: true }] }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.core.waChatStates.flat().map((e) => [e.chatJid, e.archived])).toEqual([[A, true]]);
  });

  it("un chats.update con solo el fijado no envía el archivado (ausente = sin cambio)", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    h.service.captureWaChatState([{ id: A, pinned: null }], false);
    await vi.advanceTimersByTimeAsync(1_000);
    const [estado] = h.core.waChatStates.flat();
    expect(estado).toMatchObject({ chatJid: A, pinnedAt: null });
    expect("archived" in estado!).toBe(false);
  });

  it("los estados de historias (status@broadcast) no se envían", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    h.service.captureWaChatState([{ id: "status@broadcast", archived: true }], true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.core.postWaChatStates).not.toHaveBeenCalled();
  });

  it("un fallo del núcleo no pierde el estado: se reenvía cuando vence la espera del primer reintento (30 s)", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    h.core.postWaChatStates.mockRejectedValueOnce(new Error("red caída"));
    h.service.captureWaChatState([{ id: A, archived: true }], false);
    // El reloj del arnés avanza con los temporizadores: la espera se mide con el reloj del servicio.
    const avanzar = async (ms: number) => {
      for (let t = 0; t < ms; t += 1_000) {
        h.advance(1_000);
        await vi.advanceTimersByTimeAsync(1_000);
      }
    };
    await avanzar(1_000);
    expect(h.core.waChatStates).toHaveLength(0);
    await avanzar(29_000);
    expect(h.core.waChatStates).toHaveLength(0);
    await avanzar(1_000);
    expect(h.core.waChatStates.flat().map((e) => [e.chatJid, e.archived])).toEqual([[A, true]]);
  });
  it("un estado que el núcleo no puede aplicar (aplicado:false, chat sin conversación) queda diferido: no se reenvía en bucle y sale cuando llega un mensaje del chat", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    h.core.postWaChatStates.mockResolvedValueOnce([{ chatJid: A, ok: true, aplicado: false }]);
    h.service.captureWaChatState([{ id: A, archived: true }], false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.core.postWaChatStates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.core.postWaChatStates).toHaveBeenCalledTimes(1);

    // Llega el primer mensaje del chat: el núcleo le crea la conversación y el estado diferido se envía.
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "PRIMERO", jid: A, message: { conversation: "hola" } })] }));
    await h.service.drain();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.core.postWaChatStates).toHaveBeenCalledTimes(2);
    expect(h.core.waChatStates.at(-1)).toEqual([expect.objectContaining({ chatJid: A, archived: true })]);
  });

  /*
   * Causa del fijado perdido: el fijado llega de la colección regular_low con la identidad @lid del chat. El núcleo solo
   * encuentra la conversación por su número, así que el estado se envía con el número (como el historial) y no con el @lid.
   * Si el @lid no se conoce todavía, se envía tal cual y se difiere; el diferido sale cuando llega un mensaje del número.
   */
  it("un estado de un chat @lid se envía con su número cuando el almacén de mapeos lo conoce", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    const LID = "280293961420929@lid";
    const NUMERO = "573126314409@s.whatsapp.net";
    h.net.resolvePn.mockImplementation(async (lid: string) => (lid === LID ? NUMERO : null));
    h.service.captureWaChatState([{ id: LID, pinned: PIN_MS }], false);
    await vi.advanceTimersByTimeAsync(1_000);
    const enviados = h.core.waChatStates.flat();
    expect(enviados).toEqual([expect.objectContaining({ chatJid: NUMERO, pinnedAt: new Date(PIN_MS).toISOString() })]);
  });

  it("un estado @lid diferido se libera cuando llega un mensaje del número del chat", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    const LID = "280293961420929@lid";
    const NUMERO = "573126314409@s.whatsapp.net";
    h.net.resolvePn.mockImplementation(async (lid: string) => (lid === LID ? NUMERO : null));
    h.core.postWaChatStates.mockResolvedValueOnce([{ chatJid: NUMERO, ok: true, aplicado: false }]);
    h.service.captureWaChatState([{ id: LID, pinned: PIN_MS }], false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.core.postWaChatStates).toHaveBeenCalledTimes(1);

    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "NUMERO-1", jid: NUMERO, message: { conversation: "hola" } })] }));
    await h.service.drain();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.core.postWaChatStates).toHaveBeenCalledTimes(2);
    expect(h.core.waChatStates.at(-1)).toEqual([expect.objectContaining({ chatJid: NUMERO, pinnedAt: new Date(PIN_MS).toISOString() })]);
  });
});
