import { describe, expect, it } from "vitest";
import { evaluateChat } from "../src/history/reconcile";
import { CONTACT, makeHarness, syncBatch, waMessage, BASE_SEGUNDOS_PRUEBA } from "./helpers";

/** Deja un chat con dos mensajes hechos (A antiguo, B reciente) y el chat marcado como completo. */
async function completeChatHarness() {
  const h = makeHarness();
  h.service.captureSync(
    syncBatch({
      messages: [
        waMessage({ id: "A", seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "uno" } }),
        waMessage({ id: "B", seconds: BASE_SEGUNDOS_PRUEBA + 1001, message: { conversation: "dos" } }),
      ],
      chats: [{ id: CONTACT, name: "Ana" }],
    }),
  );
  await h.service.drain();
  h.store.setChatState(CONTACT, "complete");
  return h;
}

describe("evaluateChat (criterio)", () => {
  const probe = { chatJid: CONTACT, oldestProviderId: "A", newestProviderId: "B", expectedMessages: 2 };

  it("pasa si las anclas están y hay mensajes suficientes", () => {
    const result = { chatJid: CONTACT, conversationFound: true, messageCount: 2, oldestFound: true, newestFound: true };
    expect(evaluateChat(probe, result)).toEqual([]);
  });

  it("falla por ancla reciente ausente y por recuento bajo", () => {
    const result = { chatJid: CONTACT, conversationFound: true, messageCount: 1, oldestFound: true, newestFound: false };
    expect(evaluateChat(probe, result)).toEqual(["ancla_reciente_ausente", "mensajes_insuficientes"]);
  });

  it("falla si no existe la conversación", () => {
    const result = { chatJid: CONTACT, conversationFound: false, messageCount: 0, oldestFound: false, newestFound: false };
    expect(evaluateChat(probe, result)).toEqual(["sin_conversacion"]);
  });
});

describe("HistoryService.reconcile", () => {
  it("chat completo y coherente se queda como está", async () => {
    const h = await completeChatHarness();
    const summary = await h.service.reconcile("apply");

    expect(h.core.verifyChats).toHaveBeenCalledWith([
      { chatJid: CONTACT, oldestProviderId: "A", newestProviderId: "B", expectedMessages: 2 },
    ]);
    expect(summary).toMatchObject({ checked: 1, ok: 1, failing: 0, reopened: 0, unavailable: false });
    expect(h.store.getChat(CONTACT)?.state).toBe("complete");
    expect(h.store.queueCounts().pending).toBe(0);
  });

  it("chat con hueco pasa a pending con su cursor original y reencola sus mensajes sin borrar nada", async () => {
    const h = await completeChatHarness();
    const cursorBefore = h.store.getChat(CONTACT)?.oldestKey;
    h.core.verifyChats.mockResolvedValueOnce([
      { chatJid: CONTACT, conversationFound: true, messageCount: 1, oldestFound: true, newestFound: false },
    ]);

    const summary = await h.service.reconcile("apply");

    expect(summary).toMatchObject({ failing: 1, reopened: 1, requeued: 2 });
    const chat = h.store.getChat(CONTACT);
    expect(chat?.state).toBe("pending");
    expect(chat?.oldestKey).toBe(cursorBefore);
    // Dos mensajes reencolados más el backfill del chat; ningún elemento se ha borrado.
    expect(h.store.queueCounts()).toMatchObject({ pending: 3, done: 0 });
    expect(h.core.posted.map((e) => e.providerMessageId).sort()).toEqual(["A", "B"]);
  });

  it("en modo informe evalúa pero no reabre nada", async () => {
    const h = await completeChatHarness();
    h.core.verifyChats.mockResolvedValueOnce([
      { chatJid: CONTACT, conversationFound: true, messageCount: 0, oldestFound: false, newestFound: false },
    ]);

    const summary = await h.service.reconcile("report");

    expect(summary).toMatchObject({ mode: "report", failing: 1, reopened: 0, requeued: 0 });
    expect(h.store.getChat(CONTACT)?.state).toBe("complete");
    expect(h.store.queueCounts().pending).toBe(0);
  });

  it("si la base no responde, no reabre nada y lo indica", async () => {
    const h = await completeChatHarness();
    h.core.verifyChats.mockRejectedValueOnce(new Error("conexión rechazada"));

    const summary = await h.service.reconcile("apply");

    expect(summary).toMatchObject({ unavailable: true, reopened: 0, failing: 0 });
    expect(h.store.getChat(CONTACT)?.state).toBe("complete");
    expect(h.store.queueCounts().pending).toBe(0);
  });

  it("si ningún chat tiene conversación en la base (posible desvinculación), no reabre nada", async () => {
    const h = await completeChatHarness();
    h.core.verifyChats.mockResolvedValueOnce([
      { chatJid: CONTACT, conversationFound: false, messageCount: 0, oldestFound: false, newestFound: false },
    ]);

    const summary = await h.service.reconcile("apply");

    expect(summary).toMatchObject({ scopeSuspect: true, failing: 1, reopened: 0 });
    expect(h.store.getChat(CONTACT)?.state).toBe("complete");
    expect(h.store.queueCounts().pending).toBe(0);
  });

  it("no mira chats con elementos sin terminar", async () => {
    const h = await completeChatHarness();
    h.store.enqueue("message", `${CONTACT}|C|msg`, { event: { chatJid: CONTACT, providerMessageId: "C" } }, 1);

    const summary = await h.service.reconcile("apply");

    expect(summary).toMatchObject({ skippedPending: 1, checked: 0 });
    expect(h.core.verifyChats).not.toHaveBeenCalled();
  });
});

describe("HistoryService.reconcile: chats @lid enrutados a su número", () => {
  it("un @lid cuya conversación está en su número no se reabre por no encontrarla con el LID", async () => {
    const LID = "123456789@lid";
    const PN = "5215512345678@s.whatsapp.net";
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({ id: "A", jid: LID, seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "uno" } }),
          waMessage({ id: "B", jid: LID, seconds: BASE_SEGUNDOS_PRUEBA + 1001, message: { conversation: "dos" } }),
        ],
        chats: [{ id: LID, name: "Ana" }],
      }),
    );
    await h.service.drain();
    h.store.setChatState(LID, "complete");
    h.net.resolvePn.mockResolvedValue(PN);
    // La base guarda la conversación con el número, como hace la ingesta de historial para un chat enrutado.
    h.core.verifyChats.mockImplementation(async (chats: Array<{ chatJid: string }>) =>
      chats.map((c) => ({
        chatJid: c.chatJid,
        conversationFound: c.chatJid === PN,
        messageCount: c.chatJid === PN ? 2 : 0,
        oldestFound: c.chatJid === PN,
        newestFound: c.chatJid === PN,
      })),
    );

    const summary = await h.service.reconcile("apply");

    expect(summary).toMatchObject({ checked: 1, ok: 1, failing: 0, reopened: 0 });
    expect(h.store.getChat(LID)?.state).toBe("complete");
  });
});
