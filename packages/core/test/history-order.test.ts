import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import {
  ingestHistoryEvent,
  ingestInbound,
  orderHistoryMessages,
  reorderConversationHistory,
  type Message,
  type OrderableMessage,
} from "../src";
import { channelIdentityId } from "../src/identity";
import {
  CHANNEL,
  FixedClock,
  ORG,
  SequentialIds,
  T0,
  emptyPorts,
  inboundEvent,
  newConversation,
} from "./fakes";

const JID = "34600000001";
const HOUR = 3_600_000;
const at = (hoursFromT0: number) => new Date(T0.getTime() + hoursFromT0 * HOUR);

describe("orderHistoryMessages (función pura)", () => {
  const items: OrderableMessage[] = [
    { id: "m-c", occurredAt: at(-1), providerMessageId: "ZZZ" },
    { id: "m-a", occurredAt: at(-3), providerMessageId: "AAA" },
    { id: "m-b", occurredAt: at(-3), providerMessageId: "BBB" },
    { id: "m-d", occurredAt: at(0), providerMessageId: "DDD" },
  ];

  it("ordena por occurredAt y, a igual instante, por providerMessageId; seq es 1..N", () => {
    expect(orderHistoryMessages(items)).toEqual([
      { id: "m-a", seq: 1 },
      { id: "m-b", seq: 2 },
      { id: "m-c", seq: 3 },
      { id: "m-d", seq: 4 },
    ]);
  });

  it("el resultado no depende del orden de entrada", () => {
    const reversed = [...items].reverse();
    const rotated = [...items.slice(2), ...items.slice(0, 2)];
    expect(orderHistoryMessages(reversed)).toEqual(orderHistoryMessages(items));
    expect(orderHistoryMessages(rotated)).toEqual(orderHistoryMessages(items));
  });

  it("es idempotente: ordenar el resultado otra vez da la misma numeración", () => {
    const first = orderHistoryMessages(items);
    // Entrada ya ordenada (como la que devuelve la base): mismo resultado exacto.
    const again = orderHistoryMessages(first.map((a) => items.find((m) => m.id === a.id)!));
    expect(again).toEqual(first);
  });

  it("lista vacía devuelve lista vacía", () => {
    expect(orderHistoryMessages([])).toEqual([]);
  });
});

function liveMessage(id: string, seq: number, createdAt: Date, providerMessageId: string): Message {
  return {
    id,
    organizationId: ORG,
    conversationId: "a0000000-0000-4000-8000-000000000001",
    seq,
    direction: "inbound",
    authorType: "contact",
    authorMembershipId: null,
    aiRunId: null,
    contentType: "text",
    body: `live ${seq}`,
    content: { type: "text", text: `live ${seq}` },
    status: "received",
    providerMessageId,
    clientRef: providerMessageId,
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    createdAt,
  };
}

function historyEvent(providerMessageId: string, hoursFromT0: number): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId,
    chatJid: JID,
    chatKind: "individual",
    chatDisplayName: "Lucía Martínez",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: at(hoursFromT0).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: `hist ${providerMessageId}` },
    origin: "history",
  };
}

describe("historial y orden de la conversación", () => {
  it("un mensaje en vivo más reciente queda al final tras importar historial antiguo y reordenar", async () => {
    const ports = emptyPorts();
    const conv = newConversation({
      identityId: channelIdentityId(ORG, JID),
      lastSeq: 1,
      automode: "HUMAN",
      version: 1,
    });
    await ports.conversations.save(conv);
    // Mensaje en vivo que llegó hace poco (seq 1, creado en T0).
    await ports.messages.save(liveMessage("live-1", 1, T0, "LIVE-NOW"));

    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
    // Historial más antiguo: llega después, así que sin reordenar quedaría al final.
    for (const [pmid, h] of [
      ["OLD-B", -2],
      ["OLD-A", -5],
      ["OLD-C", -1],
    ] as const) {
      const res = await ingestHistoryEvent(
        { event: historyEvent(pmid, h), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
        deps,
      );
      expect(res.ok).toBe(true);
    }

    // R2 (D111): cada ingesta ya coloca el histórico en su posición cronológica, sin esperar al cierre de lote.
    const beforeReorder = await ports.messages.findByConversation(conv.id, ORG);
    expect(beforeReorder.map((m) => m.providerMessageId)).toEqual(["OLD-A", "OLD-B", "OLD-C", "LIVE-NOW"]);
    expect(beforeReorder.map((m) => m.seq)).toEqual([1, 2, 3, 4]);

    // Reordenar después es una red de seguridad: no cambia nada y deja el mismo resultado.
    const out = await reorderConversationHistory({ organizationId: ORG, conversationId: conv.id }, deps);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.messageCount).toBe(4);
    expect(out.value.reassigned).toBe(0);

    const ordered = await ports.messages.findByConversation(conv.id, ORG);
    expect(ordered.map((m) => m.providerMessageId)).toEqual(["OLD-A", "OLD-B", "OLD-C", "LIVE-NOW"]);
    expect(ordered.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect((await ports.conversations.findById(conv.id, ORG))?.lastSeq).toBe(4);
  });

  it("reordenar otra vez no escribe nada (idempotente)", async () => {
    const ports = emptyPorts();
    await ports.conversations.save(newConversation({ identityId: channelIdentityId(ORG, JID), lastSeq: 0, version: 0 }));
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
    await ingestHistoryEvent(
      { event: historyEvent("H-2", -1), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    );
    await ingestHistoryEvent(
      { event: historyEvent("H-1", -4), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    );

    const convId = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!.id;
    // Estado heredado de antes de R2: la ingesta dejó el seq en orden de llegada. Se reproduce intercambiando los seq.
    const porPmid = new Map((await ports.messages.findByConversation(convId, ORG)).map((m) => [m.providerMessageId, m]));
    await ports.historyMessages!.assignSeqs(convId, ORG, [
      { id: porPmid.get("H-2")!.id, seq: porPmid.get("H-1")!.seq },
      { id: porPmid.get("H-1")!.id, seq: porPmid.get("H-2")!.seq },
    ]);
    const first = await reorderConversationHistory({ organizationId: ORG, conversationId: convId }, deps);
    const second = await reorderConversationHistory({ organizationId: ORG, conversationId: convId }, deps);
    expect(first.ok && first.value.reassigned).toBe(2);
    expect(second.ok && second.value.reassigned).toBe(0);
  });

  it("la ingesta en vivo sigue asignando seq al final, como antes", async () => {
    const ports = emptyPorts();
    await ports.conversations.save(newConversation({ identityId: channelIdentityId(ORG, JID), lastSeq: 2, automode: "HUMAN" }));
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds(), jobs: undefined };
    const res = await ingestInbound(
      {
        event: inboundEvent({ externalContactId: JID, providerEventId: "LIVE-2", providerMessageId: "LIVE-2" }),
        organizationId: ORG,
        channelId: CHANNEL,
        signatureVerified: true,
      },
      deps,
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect((await ports.messages.findById(res.value.messageId!, ORG))?.seq).toBe(3);
  });

  it("reordenar una conversación inexistente devuelve NOT_FOUND", async () => {
    const ports = emptyPorts();
    const res = await reorderConversationHistory(
      { organizationId: ORG, conversationId: "b0000000-0000-4000-8000-000000000099" },
      ports,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("NOT_FOUND");
  });
});

describe("etapa (g): la hora del último mensaje se recalcula al reordenar (D8, §3.7)", () => {
  it("cada reordenación llama a la etapa (g) de su conversación, también cuando no cambia nada", async () => {
    const ports = emptyPorts();
    await ports.conversations.save(newConversation({ identityId: channelIdentityId(ORG, JID), lastSeq: 0, version: 0 }));
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
    await ingestHistoryEvent(
      { event: historyEvent("H-1", -4), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    );
    const convId = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!.id;

    await reorderConversationHistory({ organizationId: ORG, conversationId: convId }, deps);
    const second = await reorderConversationHistory({ organizationId: ORG, conversationId: convId }, deps);
    expect(second.ok && second.value.reassigned).toBe(0);
    expect(ports.historyMessages.recalculos).toEqual([
      { conversationId: convId, organizationId: ORG },
      { conversationId: convId, organizationId: ORG },
    ]);
  });

  it("una conversación sin mensajes también pasa por la etapa (g), que no le fija hora", async () => {
    const ports = emptyPorts();
    const conv = newConversation({ lastSeq: 0, version: 0, lastMessageAt: null });
    await ports.conversations.save(conv);
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };

    const res = await reorderConversationHistory({ organizationId: ORG, conversationId: conv.id }, deps);
    expect(res.ok && res.value.messageCount).toBe(0);
    expect(ports.historyMessages.recalculos).toEqual([{ conversationId: conv.id, organizationId: ORG }]);
    expect((await ports.conversations.findById(conv.id, ORG))?.lastMessageAt).toBeNull();
  });
});
