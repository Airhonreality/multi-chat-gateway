import { describe, expect, it } from "vitest";
import type { OutboundMessageV1 } from "@agency/contracts";
import { BaileysGatewayChannel, MemoryGatewayCommandStore, type BaileysTarget } from "../src";
import { GATEWAY_PATHS, signGatewayRequest } from "../src/protocol";

const ORG = "11111111-1111-4111-8111-111111111111";
const CHANNEL = "22222222-2222-4222-8222-222222222222";
const GATEWAY = "33333333-3333-4333-8333-333333333333";
const CONVERSATION = "44444444-4444-4444-8444-444444444444";
const SECRET = "secreto-de-prueba-no-real-0123456789abcdef";
const TARGET: BaileysTarget = { organizationId: ORG, channelId: CHANNEL, gatewayId: GATEWAY, jid: "34600000000@s.whatsapp.net" };

/** Reloj controlable: el tiempo avanza solo cuando la espera (sleep) lo pide. */
function fakeClock(startMs = 1_800_000_000_000) {
  let now = startMs;
  return {
    clock: { now: () => new Date(now) },
    sleep: async (ms: number) => {
      now += ms;
      // Cede un turno al event loop: la prueba puede reclamar y acusar entre dos consultas.
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

function textMessage(clientRef: string, text = "hola"): OutboundMessageV1 {
  return { schemaVersion: 1, conversationId: CONVERSATION, clientRef, content: { type: "text", text } };
}

function makeChannel(store = new MemoryGatewayCommandStore(), ackTimeoutMs = 10_000, resolve = true) {
  const { clock, sleep } = fakeClock();
  const channel = new BaileysGatewayChannel({
    store,
    clock,
    sleep,
    ackTimeoutMs,
    pollIntervalMs: 100,
    resolveTarget: async () => (resolve ? TARGET : null),
  });
  return { channel, store };
}

/** Simula al gateway: reclama y acusa el comando indicado. */
/** Espera a que el envío haya encolado el comando (el envío es asíncrono). */
async function waitEnqueued(store: MemoryGatewayCommandStore, id: string) {
    for (let i = 0; i < 200 && !store.snapshot(id); i++) await new Promise((r) => setTimeout(r, 0));
}

async function gatewayAck(store: MemoryGatewayCommandStore, id: string, result: Parameters<MemoryGatewayCommandStore["ack"]>[2]) {
  await waitEnqueued(store, id);
  const claimed = await store.claim(GATEWAY, 10, new Date());
  expect(claimed.map((c) => c.id)).toContain(id);
  return store.ack(GATEWAY, id, result, new Date());
}

describe("BaileysGatewayChannel: envío", () => {
  it("un límite del gateway (RATE_LIMITED) es reintentable y el reintento usa un comando nuevo", async () => {
    const store = new MemoryGatewayCommandStore();
    const { channel } = makeChannel(store);
    const id = "66666666-6666-4666-8666-666666666666";
    const primero = channel.send(textMessage(id), { organizationId: ORG, conversationId: CONVERSATION, actor: "human", expectedVersion: null });
    await gatewayAck(store, id, { status: "not_sent", code: "RATE_LIMITED", message: "pausa" });
    expect(await primero).toEqual({ ok: false, error: expect.objectContaining({ code: "RATE_LIMITED", retryable: true }) });

    // El reintento del relay vuelve a llamar con el mismo clientRef: no debe reencontrar el comando rechazado.
    const reintento = channel.send(textMessage(id), { organizationId: ORG, conversationId: CONVERSATION, actor: "human", expectedVersion: null });
    await new Promise((r) => setTimeout(r, 0));
    const nuevos = (await store.claim(GATEWAY, 10, new Date())).filter((c) => c.id !== id);
    expect(nuevos).toHaveLength(1);
    await store.ack(GATEWAY, nuevos[0]!.id, { status: "sent", providerMessageId: "3EB0NUEVO" }, new Date());
    expect(await reintento).toEqual({ ok: true, value: { providerMessageId: "3EB0NUEVO" } });
    expect(store.snapshot(id)?.status).toBe("rejected");
  });

  it("devuelve el providerMessageId cuando el gateway acusa el envío", async () => {
    const store = new MemoryGatewayCommandStore();
    const { channel } = makeChannel(store);
    const id = "55555555-5555-4555-8555-555555555555";
    // El gateway acusa en cuanto el comando existe (mismo efecto que su consulta periódica).
    const pending = channel.send(textMessage(id), { organizationId: ORG, conversationId: CONVERSATION, actor: "human", expectedVersion: null });
    await gatewayAck(store, id, { status: "sent", providerMessageId: "3EB0ABCDEF" });
    const result = await pending;
    expect(result).toEqual({ ok: true, value: { providerMessageId: "3EB0ABCDEF" } });
    expect(store.snapshot(id)?.status).toBe("sent");
  });

  it("sin acuse: resultado desconocido, el comando se cancela y no hay reintento", async () => {
    const store = new MemoryGatewayCommandStore();
    const { channel } = makeChannel(store, 1_000);
    const id = "66666666-6666-4666-8666-666666666666";
    const result = await channel.send(textMessage(id), { organizationId: ORG, conversationId: CONVERSATION, actor: "human", expectedVersion: null });
    expect(result).toEqual({ ok: true, value: { providerMessageId: null } });
    // Nunca llegó al gateway: queda cancelado y el gateway no lo reclama.
    expect(store.snapshot(id)?.status).toBe("cancelled");
    expect(await store.claim(GATEWAY, 10, new Date())).toEqual([]);
  });

  it("gateway caído tras reclamar: sin acuse el comando sigue entregado (no se cancela) y el resultado es desconocido", async () => {
    const store = new MemoryGatewayCommandStore();
    const { channel } = makeChannel(store, 1_000);
    const id = "77777777-7777-4777-8777-777777777777";
    // Un proceso reclama el comando y muere antes de acusar.
    const sending = channel.send(textMessage(id), { organizationId: ORG, conversationId: CONVERSATION, actor: "human", expectedVersion: null });
    await waitEnqueued(store, id);
    await store.claim(GATEWAY, 10, new Date());
    const result = await sending;
    expect(result).toEqual({ ok: true, value: { providerMessageId: null } });
    expect(store.snapshot(id)?.status).toBe("delivered");
  });

  it("un acuse 'unknown' del gateway también es resultado desconocido, no fallo reintentable", async () => {
    const store = new MemoryGatewayCommandStore();
    const { channel } = makeChannel(store);
    const id = "88888888-8888-4888-8888-888888888888";
    const pending = channel.send(textMessage(id), { organizationId: ORG, conversationId: CONVERSATION, actor: "human", expectedVersion: null });
    await gatewayAck(store, id, { status: "unknown", code: "SEND_THREW" });
    expect(await pending).toEqual({ ok: true, value: { providerMessageId: null } });
  });

  it("un destinatario rechazado por el gateway es error permanente (no se reintenta)", async () => {
    const store = new MemoryGatewayCommandStore();
    const { channel } = makeChannel(store);
    const id = "99999999-9999-4999-8999-999999999999";
    const pending = channel.send(textMessage(id), { organizationId: ORG, conversationId: CONVERSATION, actor: "human", expectedVersion: null });
    await gatewayAck(store, id, { status: "not_sent", code: "INVALID_RECIPIENT", message: "jid" });
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ code: "INVALID_NUMBER", retryable: false });
  });

  it("sin destinatario en la conversación: error permanente sin encolar", async () => {
    const store = new MemoryGatewayCommandStore();
    const { channel } = makeChannel(store, 1_000, false);
    const result = await channel.send(textMessage("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"), { organizationId: ORG, conversationId: CONVERSATION, actor: "human", expectedVersion: null });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_NUMBER");
  });

  it("no envía contenido que el canal no implementa (plantillas, medios)", async () => {
    const { channel } = makeChannel();
    const result = await channel.send(
      { schemaVersion: 1, conversationId: CONVERSATION, clientRef: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", content: { type: "template", name: "x", language: "es" } },
      { organizationId: ORG, conversationId: CONVERSATION, actor: "human", expectedVersion: null },
    );
    expect(result.ok).toBe(false);
  });

  it("reenviar el mismo clientRef no crea un segundo comando", async () => {
    const store = new MemoryGatewayCommandStore();
    const first = await store.enqueue({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", organizationId: ORG, channelId: CHANNEL, gatewayId: GATEWAY, jid: TARGET.jid, text: "a", now: new Date() });
    const second = await store.enqueue({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", organizationId: ORG, channelId: CHANNEL, gatewayId: GATEWAY, jid: TARGET.jid, text: "a", now: new Date() });
    expect([first.created, second.created]).toEqual([true, false]);
  });
});

describe("BaileysGatewayChannel: recepción y firma", () => {
  const channel = makeChannel().channel;
  const secrets = { gatewayId: GATEWAY, sharedSecret: SECRET };
  const body = JSON.stringify({ kind: "health", health: { type: "heartbeat", detail: {} } });
  // Mismo instante que el reloj simulado de makeChannel.
  const now = 1_800_000_000_000;
  const headers = (over: { timestampMs?: number; secret?: string } = {}) =>
    signGatewayRequest({ secret: over.secret ?? SECRET, gatewayId: GATEWAY, method: "POST", path: GATEWAY_PATHS.events, body, timestampMs: over.timestampMs ?? now });

  it("verifyInbound acepta una firma válida y rechaza alteraciones y desfases", () => {
    expect(channel.verifyInbound({ headers: headers(), body }, secrets)).toEqual({ ok: true });
    expect(channel.verifyInbound({ headers: headers(), body: body + " " }, secrets).ok).toBe(false);
    expect(channel.verifyInbound({ headers: headers({ timestampMs: now - 6 * 60_000 }), body }, secrets)).toEqual({ ok: false, code: "CLOCK_SKEW" });
    expect(channel.verifyInbound({ headers: headers({ secret: "otro" }), body }, { gatewayId: GATEWAY, sharedSecret: SECRET }).ok).toBe(false);
  });

  it("declara capacidades sin ventana de 24 h ni confirmación por webhook", () => {
    expect(channel.capabilities).toMatchObject({ customerWindowHours: null, supportsTemplates: false, deliveryGuarantee: "provider-ack", idempotentSend: false, supportsReadReceipts: false });
  });
});
