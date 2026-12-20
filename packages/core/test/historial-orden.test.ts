import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import {
  channelIdentityId,
  colocarEnOrden,
  ingestHistoryEvent,
  orderHistoryMessages,
  planificarOrdenChat,
  repararOrdenHistorial,
  reorderConversationHistory,
  ultimoInstanteContable,
  type UseCaseResult,
} from "../src";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, newConversation } from "./fakes";

const JID = "34600000077";
const HOUR = 3_600_000;

function historyEvent(providerMessageId: string, horasDesdeT0: number, over: Partial<HistoryEventV2> = {}): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId,
    chatJid: JID,
    chatKind: "individual",
    chatDisplayName: "Chat de orden",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() + horasDesdeT0 * HOUR).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: `texto ${providerMessageId}` },
    origin: "history",
    ...over,
  };
}

function ok<T>(r: UseCaseResult<T>): T {
  if (!r.ok) throw new Error(`caso de uso falló: ${r.error.code}`);
  return r.value;
}

/** Un lote desordenado: llega E-2, E-4, E-1, E-5, E-3. E-3 y E-4 tienen el mismo instante (desempata providerMessageId). */
const LOTE = [
  historyEvent("E-2", -1),
  historyEvent("E-4", -3),
  historyEvent("E-1", -5),
  historyEvent("E-5", -4),
  historyEvent("E-3", -3),
];
const ORDEN_ESPERADO = ["E-1", "E-5", "E-3", "E-4", "E-2"];

describe("R2: la ingesta coloca cada mensaje en su posición cronológica", () => {
  it("un lote desordenado produce seq en orden (occurredAt, providerMessageId) y última hora correcta", async () => {
    const ports = emptyPorts();
    await ports.conversations.save(
      newConversation({ identityId: channelIdentityId(ORG, JID), lastSeq: 0, version: 0, lastMessageAt: null }),
    );
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };

    for (const event of LOTE) {
      ok(await ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps));
    }

    const convId = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!.id;
    const mensajes = await ports.messages.findByConversation(convId, ORG);
    // Sin cerrar el lote: el orden ya está fijado por la propia ingesta.
    expect(mensajes.map((m) => m.providerMessageId)).toEqual(ORDEN_ESPERADO);
    expect(mensajes.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
    expect((await ports.conversations.findById(convId, ORG))?.lastSeq).toBe(5);
    // Hora del último mensaje: el máximo occurredAt del lote (E-2, T0 - 1 h).
    expect((await ports.conversations.findById(convId, ORG))?.lastMessageAt).toEqual(new Date(T0.getTime() - HOUR));
  });

  it("un duplicado no mueve seq ni la hora del último mensaje", async () => {
    const ports = emptyPorts();
    await ports.conversations.save(
      newConversation({ identityId: channelIdentityId(ORG, JID), lastSeq: 0, version: 0, lastMessageAt: null }),
    );
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
    for (const event of LOTE) {
      ok(await ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps));
    }
    const convId = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!.id;
    const antes = (await ports.messages.findByConversation(convId, ORG)).map((m) => `${m.providerMessageId}:${m.seq}`);

    const r = ok(await ingestHistoryEvent({ event: LOTE[0]!, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps));
    expect(r.isDuplicate).toBe(true);
    const despues = (await ports.messages.findByConversation(convId, ORG)).map((m) => `${m.providerMessageId}:${m.seq}`);
    expect(despues).toEqual(antes);
  });

  it("el cierre de lote sobre un chat ya ordenado no reasigna nada", async () => {
    const ports = emptyPorts();
    await ports.conversations.save(
      newConversation({ identityId: channelIdentityId(ORG, JID), lastSeq: 0, version: 0, lastMessageAt: null }),
    );
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
    for (const event of LOTE) {
      ok(await ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps));
    }
    const convId = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!.id;
    const cierre = ok(await reorderConversationHistory({ organizationId: ORG, conversationId: convId }, deps));
    expect(cierre.reassigned).toBe(0);
  });
});

describe("R2: reparación del orden (etapa de pipeline)", () => {
  async function prepararChatDesordenado() {
    const ports = emptyPorts();
    await ports.conversations.save(
      newConversation({ identityId: channelIdentityId(ORG, JID), lastSeq: 0, version: 0, lastMessageAt: null }),
    );
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
    for (const event of [historyEvent("R-1", -5), historyEvent("R-2", -1), historyEvent("R-3", -3)]) {
      ok(await ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps));
    }
    const convId = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!.id;
    // Estado heredado: seq intercambiados, lastSeq inflado y hora del último mensaje falsa.
    const porPmid = new Map((await ports.messages.findByConversation(convId, ORG)).map((m) => [m.providerMessageId, m]));
    await ports.historyMessages!.assignSeqs(convId, ORG, [
      { id: porPmid.get("R-1")!.id, seq: porPmid.get("R-2")!.seq },
      { id: porPmid.get("R-2")!.id, seq: porPmid.get("R-1")!.seq },
    ]);
    const c = (await ports.conversations.findById(convId, ORG))!;
    ports.conversations.items.set(convId, { ...c, lastSeq: 7, lastMessageAt: T0 });
    return { ports, convId };
  }

  it("dry-run cuenta sin escribir; la pasada real corrige; una segunda pasada no cambia nada", async () => {
    const { ports, convId } = await prepararChatDesordenado();
    const simulada = ok(await repararOrdenHistorial({ organizationId: ORG, dryRun: true }, ports));
    expect(simulada).toMatchObject({ dryRun: true, chats: 1, chatsCorregidos: 1, lastSeqCorregidos: 1, lastMessageAtCorregidos: 1 });
    expect(simulada.mensajesRenumerados).toBe(2);
    expect((await ports.conversations.findById(convId, ORG))?.lastSeq).toBe(7); // dry-run no escribe

    const real = ok(await repararOrdenHistorial({ organizationId: ORG, dryRun: false }, ports));
    expect(real).toMatchObject({ dryRun: false, chats: 1, chatsCorregidos: 1, lastSeqCorregidos: 1, lastMessageAtCorregidos: 1 });
    const mensajes = await ports.messages.findByConversation(convId, ORG);
    expect(mensajes.map((m) => m.providerMessageId)).toEqual(["R-1", "R-3", "R-2"]);
    expect(mensajes.map((m) => m.seq)).toEqual([1, 2, 3]);
    const conv = (await ports.conversations.findById(convId, ORG))!;
    expect(conv.lastSeq).toBe(3);
    expect(conv.lastMessageAt).toEqual(new Date(T0.getTime() - HOUR));

    const segunda = ok(await repararOrdenHistorial({ organizationId: ORG, dryRun: false }, ports));
    expect(segunda).toMatchObject({ chatsCorregidos: 0, mensajesRenumerados: 0, lastSeqCorregidos: 0, lastMessageAtCorregidos: 0, fallidos: 0 });
  });
});

describe("R2: funciones puras del orden", () => {
  const m = (id: string, horas: number | null, pmid: string | null = id, extra: Record<string, unknown> = {}) => ({
    id,
    occurredAt: horas === null ? null : new Date(T0.getTime() + horas * HOUR),
    createdAt: new Date(T0.getTime() + 9 * HOUR),
    providerMessageId: pmid,
    ...extra,
  });

  it("orderHistoryMessages usa el instante de occurredAt y el providerMessageId como desempate", () => {
    const orden = orderHistoryMessages([
      { id: "x", occurredAt: new Date(T0.getTime() + 2 * HOUR), providerMessageId: "B" },
      { id: "y", occurredAt: new Date(T0.getTime() + 2 * HOUR), providerMessageId: "A" },
      { id: "z", occurredAt: new Date(T0.getTime() + 1 * HOUR), providerMessageId: null },
    ]);
    expect(orden).toEqual([
      { id: "z", seq: 1 },
      { id: "y", seq: 2 },
      { id: "x", seq: 3 },
    ]);
  });

  it("ultimoInstanteContable ignora reservas, fechas fuera de rango y mensajes sin instante", () => {
    const hora = ultimoInstanteContable([
      { ...m("a", -2), origin: "history", status: "sent" },
      { ...m("b", -1), origin: "history", status: "queued" }, // reserva: no cuenta
      { ...m("c", null), origin: "history", status: "sent" }, // historial sin occurredAt: no cuenta
      { ...m("d", -3), origin: "realtime", status: "received" },
      { ...m("e", 0, "e", { occurredAt: new Date("1970-01-02T00:00:00Z") }), origin: "realtime", status: "sent" },
    ]);
    expect(hora).toEqual(new Date(T0.getTime() - 2 * HOUR));
    expect(ultimoInstanteContable([])).toBeNull();
  });

  it("colocarEnOrden no escribe si el mensaje nuevo es el último y reparte los seq del grupo si no lo es", () => {
    const nuevo = { id: "n", occurredAt: new Date(T0.getTime() - 2 * HOUR), createdAt: T0, providerMessageId: "N", seq: 4 };
    const posteriores = [
      { id: "p1", occurredAt: new Date(T0.getTime() - 1 * HOUR), createdAt: T0, providerMessageId: "P1", seq: 2 },
      { id: "p2", occurredAt: new Date(T0.getTime() - 0 * HOUR), createdAt: T0, providerMessageId: "P2", seq: 3 },
    ];
    expect(colocarEnOrden(nuevo, [])).toEqual([]);
    expect(colocarEnOrden(nuevo, [nuevo])).toEqual([]);
    // Nuevo antes que p1 y p2: el grupo {2, 3, 4} queda como {2, 3, 4} en orden n, p1, p2.
    expect(colocarEnOrden(nuevo, posteriores)).toEqual([
      { id: "n", seq: 2 },
      { id: "p1", seq: 3 },
      { id: "p2", seq: 4 },
    ]);
  });

  it("planificarOrdenChat: un chat ya correcto no tiene nada que reasignar ni que fijar", () => {
    const mensajes = [
      { ...m("a", -2), origin: "history", status: "sent", seq: 1 },
      { ...m("b", -1), origin: "history", status: "sent", seq: 2 },
    ];
    const plan = planificarOrdenChat(mensajes, { lastSeq: 2, lastMessageAt: new Date(T0.getTime() - HOUR) });
    expect(plan.reasignaciones).toEqual([]);
    expect(plan.lastSeqCambia).toBe(false);
    expect(plan.lastMessageAtCambia).toBe(false);
  });
});
