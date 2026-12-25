import { describe, expect, it } from "vitest";
import {
  approveAiDraft,
  dispatchMessage,
  ingestInbound,
  rejectAiDraft,
  relayOutbox,
  retryMessage,
} from "../src";
import { channelIdentityId } from "../src/identity";
import {
  CHANNEL,
  FixedClock,
  MEMBERSHIP,
  ORG,
  OTHER_ORG,
  ScriptedChannel,
  SequentialIds,
  emptyPorts,
  inboundEvent,
  newConversation,
  T0,
} from "./fakes";

function setup(conv = newConversation(), seed = true) {
  const ports = emptyPorts();
  const clock = new FixedClock(T0);
  const ids = new SequentialIds();
  if (seed) void ports.conversations.save(conv);
  const deps = { ...ports, clock, ids };
  return { ports, clock, ids, deps, conv };
}

const text = (t: string) => ({ kind: "text" as const, text: t });

describe("ingestInbound: recibir mensaje entrante", () => {
  it("crea contacto y conversación en HUMAN, guarda el mensaje y marca el evento como procesado", async () => {
    const { ports, deps } = setup(undefined, false);
    const res = await ingestInbound(
      { event: inboundEvent(), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({ isDuplicate: false, routedToAi: false });

    const conv = await ports.conversations.findById(res.value.conversationId!, ORG);
    expect(conv).toMatchObject({ automode: "HUMAN", unreadCount: 1, status: "open", version: 1, lastSeq: 1 });
    expect(conv?.contactId).not.toBeNull();

    const msg = await ports.messages.findById(res.value.messageId!, ORG);
    expect(msg).toMatchObject({ direction: "inbound", authorType: "contact", seq: 1, body: "Hola, ¿cuánto cuesta una mesa?" });

    const stored = [...ports.inboundEvents.items.values()][0];
    expect(stored?.processedAt).not.toBeNull();
  });

  it("un reenvío del mismo webhook no crea otro mensaje (idempotente por id externo)", async () => {
    const { ports, deps } = setup(undefined, false);
    const input = { event: inboundEvent(), organizationId: ORG, channelId: CHANNEL, signatureVerified: true };
    await ingestInbound(input, deps);
    const again = await ingestInbound(input, deps);
    await ingestInbound(input, deps);

    expect(again).toEqual({
      ok: true,
      value: { conversationId: null, messageId: null, isDuplicate: true, routedToAi: false, cursorSeq: null, reordered: false },
    });
    const conv = [...ports.conversations.items.values()][0]!;
    const msgs = await ports.messages.findByConversation(conv.id, ORG);
    expect(msgs).toHaveLength(1);
    expect(conv.version).toBe(1);
  });

  it("en una conversación con IA activa indica que la respuesta va a la IA", async () => {
    const { deps, conv } = setup(newConversation({ automode: "AI_ON", contactId: null, identityId: channelIdentityId(ORG, "34600000001"), channelId: CHANNEL }));
    const res = await ingestInbound(
      { event: inboundEvent(), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    );
    expect(res.ok && res.value.routedToAi).toBe(true);
    expect(res.ok && res.value.conversationId).toBe(conv.id);
  });

  it("rechaza un evento de otra organización o canal", async () => {
    const { deps } = setup();
    const res = await ingestInbound(
      { event: inboundEvent({ organizationId: OTHER_ORG } as never), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    );
    expect(res).toMatchObject({ ok: false, error: { code: "SCOPE_MISMATCH" } });
  });

  it("rechaza un evento cuya firma no está verificada y no lo guarda", async () => {
    const { ports, deps } = setup();
    const res = await ingestInbound(
      { event: inboundEvent(), organizationId: ORG, channelId: CHANNEL, signatureVerified: false },
      deps,
    );
    expect(res).toMatchObject({ ok: false, error: { code: "SIGNATURE_INVALID" } });
    expect(ports.inboundEvents.items.size).toBe(0);
  });
});

describe("dispatchMessage: responder", () => {
  it("el operador crea un mensaje saliente en cola y encola el envío en el outbox", async () => {
    const { ports, deps, conv } = setup();
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Hola, le envío el presupuesto"), actor: "human", expectedVersion: conv.version, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // La conversación por defecto está en IA activa: el envío humano la pasa a HUMAN (D-15), y ese cambio avanza la versión una vez más.
    expect(res.value).toMatchObject({ canceled: false, seq: conv.lastSeq + 1, version: conv.version + 2, modeChanged: true });

    const msg = await ports.messages.findById(res.value.messageId!, ORG);
    expect(msg).toMatchObject({ direction: "outbound", authorType: "human", status: "queued", authorMembershipId: MEMBERSHIP });
    const items = [...ports.outbox.items.values()];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "message.send", status: "pending", aggregateId: res.value.messageId });
  });

  it("rechaza el envío del operador si la ventana de 24 h está cerrada", async () => {
    const { deps, clock, conv, ports } = setup();
    clock.advanceHours(25);
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Hola"), actor: "human", expectedVersion: null, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(res).toMatchObject({ ok: false, error: { code: "WINDOW_CLOSED" } });
    expect(ports.outbox.items.size).toBe(0);
  });

  it("canal baileys-gateway: el operador envía aunque la ventana de 24 h esté cerrada", async () => {
    const { deps, clock, conv, ports } = setup();
    clock.advanceHours(25);
    ports.conversations.providers.set(conv.id, "baileys-gateway");
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Hola"), actor: "human", expectedVersion: null, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(res).toMatchObject({ ok: true, value: { canceled: false } });
    expect(ports.outbox.items.size).toBe(1);
  });

  it("rechaza el envío con una versión obsoleta (CONCURRENT_UPDATE)", async () => {
    const { deps, conv } = setup();
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Hola"), actor: "human", expectedVersion: conv.version - 1, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(res).toMatchObject({ ok: false, error: { code: "CONCURRENT_UPDATE" } });
  });

  it("la IA se cancela si la conversación está en modo HUMAN, sin crear mensaje", async () => {
    const { ports, deps, conv } = setup(newConversation({ automode: "HUMAN" }));
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Respuesta IA"), actor: "ai", expectedVersion: conv.version, actorMembershipId: null },
      deps,
    );
    expect(res).toEqual({ ok: true, value: { messageId: null, seq: null, version: null, canceled: true, reason: "AUTOMODE_HUMAN", modeChanged: false } });
    expect(ports.messages.items.size).toBe(0);
    expect(ports.outbox.items.size).toBe(0);
  });

  it("un operador que escribe mientras la IA prepara respuesta impide el envío de la IA (carrera)", async () => {
    const { ports, deps, conv } = setup(newConversation({ automode: "AI_ON" }));
    const staleVersion = conv.version;
    // El operador escribe primero: avanza la versión.
    const human = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Lo reviso yo"), actor: "human", expectedVersion: null, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(human.ok).toBe(true);

    const ai = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Respuesta IA"), actor: "ai", expectedVersion: staleVersion, actorMembershipId: null },
      deps,
    );
    // El envío humano pasó la conversación a HUMAN (D-15): la IA se cancela por modo, no por versión.
    expect(ai).toEqual({ ok: true, value: { messageId: null, seq: null, version: null, canceled: true, reason: "AUTOMODE_HUMAN", modeChanged: false } });
    expect(ports.outbox.items.size).toBe(1);
  });

  it("un envío del operador sin versión reintenta si otra escritura avanzó la versión a mitad", async () => {
    const { ports, deps, conv } = setup(newConversation({ automode: "AI_ON" }));
    const real = ports.conversations.incrementSeqAndVersion.bind(ports.conversations);
    let calls = 0;
    ports.conversations.incrementSeqAndVersion = async (...args) => {
      calls += 1;
      if (calls === 1) {
        // Otra escritura (p. ej. un inbound) gana la carrera entre la lectura y la reserva.
        await real(conv.id, ORG, conv.version, null);
        return null;
      }
      return real(...args);
    };
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Llego en un momento"), actor: "human", expectedVersion: null, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({ canceled: false, seq: conv.lastSeq + 2 });
    expect(ports.outbox.items.size).toBe(1);
  });

  it("un texto vacío se rechaza", async () => {
    const { deps, conv } = setup();
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("   "), actor: "human", expectedVersion: null, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(res).toMatchObject({ ok: false, error: { code: "EMPTY_BODY" } });
  });

  it("una conversación de otra organización no se encuentra", async () => {
    const { deps, conv } = setup();
    const res = await dispatchMessage(
      { organizationId: OTHER_ORG, conversationId: conv.id, intent: text("Hola"), actor: "human", expectedVersion: null, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(res).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("D-15: un envío humano con la IA activa pasa la conversación a modo HUMAN en la misma operación", async () => {
    const { ports, deps, conv } = setup(newConversation({ automode: "AI_ON" }));
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Lo atiendo yo"), actor: "human", expectedVersion: conv.version, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({ canceled: false, modeChanged: true, seq: conv.lastSeq + 1 });

    const stored = await ports.conversations.findById(conv.id, ORG);
    expect(stored).toMatchObject({ automode: "HUMAN", automodeReason: "Respuesta manual del operador" });
    expect(res.value.version).toBe(stored?.version);
    expect(ports.outbox.items.size).toBe(1);
  });

  it("D-15: un envío humano sin versión fijada también cambia el modo a HUMAN", async () => {
    const { ports, deps, conv } = setup(newConversation({ automode: "AI_ON" }));
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Hola"), actor: "human", expectedVersion: null, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(res).toMatchObject({ ok: true, value: { canceled: false, modeChanged: true } });
    expect((await ports.conversations.findById(conv.id, ORG))?.automode).toBe("HUMAN");
  });

  it("D-15: el envío de la IA no cambia el modo de la conversación", async () => {
    const { ports, deps, conv } = setup(newConversation({ automode: "AI_ON" }));
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Respuesta IA"), actor: "ai", expectedVersion: conv.version, actorMembershipId: null },
      deps,
    );
    expect(res).toMatchObject({ ok: true, value: { canceled: false, modeChanged: false } });
    expect((await ports.conversations.findById(conv.id, ORG))?.automode).toBe("AI_ON");
  });

  it("D-15: un envío humano en modo HUMAN no cambia el modo ni la razón", async () => {
    const { ports, deps, conv } = setup(newConversation({ automode: "HUMAN", automodeReason: "Escalado previo" }));
    const res = await dispatchMessage(
      { organizationId: ORG, conversationId: conv.id, intent: text("Hola"), actor: "human", expectedVersion: conv.version, actorMembershipId: MEMBERSHIP },
      deps,
    );
    expect(res).toMatchObject({ ok: true, value: { canceled: false, modeChanged: false } });
    expect(await ports.conversations.findById(conv.id, ORG)).toMatchObject({ automode: "HUMAN", automodeReason: "Escalado previo" });
  });
});

async function queuedMessage(deps: ReturnType<typeof setup>["deps"], conversationId: string) {
  const res = await dispatchMessage(
    { organizationId: ORG, conversationId, intent: text("Su pedido está listo"), actor: "human", expectedVersion: null, actorMembershipId: MEMBERSHIP },
    deps,
  );
  if (!res.ok || res.value.messageId === null) throw new Error("no se encoló");
  return res.value.messageId;
}

describe("relayOutbox: estados de entrega", () => {
  it("un envío correcto deja el mensaje en sent con id de proveedor y el outbox en done", async () => {
    const { ports, deps, conv } = setup();
    const id = await queuedMessage(deps, conv.id);
    const channel = new ScriptedChannel();
    const res = await relayOutbox({ workerId: "w1", limit: 10 }, { ...deps, channel: channel as never });
    expect(res).toEqual({ ok: true, value: { claimed: 1, sent: 1, unknown: 0, failed: 0 } });
    const msg = await ports.messages.findById(id, ORG);
    expect(msg).toMatchObject({ status: "sent", providerMessageId: "p-1" });
    expect([...ports.outbox.items.values()][0]?.status).toBe("done");
  });

  it("un resultado sin id de proveedor queda en unknown, no en sent", async () => {
    const { ports, deps, conv } = setup();
    const id = await queuedMessage(deps, conv.id);
    const channel = new ScriptedChannel();
    channel.script = ["unknown"];
    const res = await relayOutbox({ workerId: "w1", limit: 10 }, { ...deps, channel: channel as never });
    expect(res.ok && res.value.unknown).toBe(1);
    expect(await ports.messages.findById(id, ORG)).toMatchObject({ status: "unknown", providerMessageId: null });
  });

  it("un error permanente deja el mensaje en failed y el elemento del outbox en dead sin reintentar", async () => {
    const { ports, deps, conv } = setup();
    const id = await queuedMessage(deps, conv.id);
    const channel = new ScriptedChannel();
    channel.script = ["permanent"];
    const res = await relayOutbox({ workerId: "w1", limit: 10 }, { ...deps, channel: channel as never });
    expect(res.ok && res.value.failed).toBe(1);
    expect(await ports.messages.findById(id, ORG)).toMatchObject({ status: "failed" });
    expect([...ports.outbox.items.values()][0]?.status).toBe("dead");
  });

  it("canal no disponible (modo real): fallo sin reintento, mensaje failed con esa causa, nunca sent", async () => {
    const { ports, deps, conv } = setup();
    const id = await queuedMessage(deps, conv.id);
    const sent: unknown[] = [];
    // retryable: true a propósito: el relay no debe reintentar un canal que no existe.
    const channel = {
      send: async (msg: unknown) => {
        sent.push(msg);
        return { ok: false as const, error: { code: "CHANNEL_UNAVAILABLE", message: "canal no disponible", retryable: true } };
      },
    };
    const res = await relayOutbox({ workerId: "w1", limit: 10 }, { ...deps, channel: channel as never });
    expect(res).toEqual({ ok: true, value: { claimed: 1, sent: 0, unknown: 0, failed: 1 } });
    expect(sent).toHaveLength(1);
    expect(await ports.messages.findById(id, ORG)).toMatchObject({ status: "failed", providerMessageId: null });
    expect([...ports.outbox.items.values()][0]?.status).toBe("dead");
  });

  it("un segundo relay no reenvía un mensaje ya entregado", async () => {
    const { deps, conv } = setup();
    await queuedMessage(deps, conv.id);
    const channel = new ScriptedChannel();
    await relayOutbox({ workerId: "w1", limit: 10 }, { ...deps, channel: channel as never });
    await relayOutbox({ workerId: "w1", limit: 10 }, { ...deps, channel: channel as never });
    expect(channel.sent).toHaveLength(1);
  });
});

describe("C8: la hora de la conversación avanza solo cuando el envío sale de la cola (D95)", () => {
  const HORA = 3_600_000;
  const antes = new Date(T0.getTime() - 3 * HORA);
  const conAntes = () => newConversation({ lastMessageAt: antes });

  it("reservar un envío no mueve la hora de la conversación", async () => {
    const { ports, deps, conv } = setup(conAntes());
    await queuedMessage(deps, conv.id);
    expect((await ports.conversations.findById(conv.id, ORG))?.lastMessageAt).toEqual(antes);
  });

  it("un envío que llega a sent mueve la hora al instante del mensaje (su reserva), no al del envío", async () => {
    const { ports, deps, conv } = setup(conAntes());
    const id = await queuedMessage(deps, conv.id);
    const luego = new FixedClock(new Date(T0.getTime() + HORA));
    await relayOutbox({ workerId: "w1", limit: 10 }, { ...deps, clock: luego, channel: new ScriptedChannel() as never });
    expect(await ports.messages.findById(id, ORG)).toMatchObject({ status: "sent" });
    expect((await ports.conversations.findById(conv.id, ORG))?.lastMessageAt).toEqual(T0);
  });

  it("un envío cancelado no mueve la hora de la conversación", async () => {
    const { ports, deps, conv } = setup(conAntes());
    const id = await queuedMessage(deps, conv.id);
    await ports.messages.updateStatus(id, ORG, "canceled");
    const channel = new ScriptedChannel();
    await relayOutbox({ workerId: "w1", limit: 10 }, { ...deps, channel: channel as never });
    expect(channel.sent).toHaveLength(0);
    expect((await ports.conversations.findById(conv.id, ORG))?.lastMessageAt).toEqual(antes);
  });

  it("un envío fallido mueve la hora al instante del mensaje", async () => {
    const { ports, deps, conv } = setup(conAntes());
    const id = await queuedMessage(deps, conv.id);
    const channel = new ScriptedChannel();
    channel.script = ["permanent"];
    await relayOutbox({ workerId: "w1", limit: 10 }, { ...deps, channel: channel as never });
    expect(await ports.messages.findById(id, ORG)).toMatchObject({ status: "failed" });
    expect((await ports.conversations.findById(conv.id, ORG))?.lastMessageAt).toEqual(T0);
  });

  it("un resultado desconocido (unknown) mueve la hora al instante del mensaje", async () => {
    const { ports, deps, conv } = setup(conAntes());
    const id = await queuedMessage(deps, conv.id);
    const channel = new ScriptedChannel();
    channel.script = ["unknown"];
    await relayOutbox({ workerId: "w1", limit: 10 }, { ...deps, channel: channel as never });
    expect(await ports.messages.findById(id, ORG)).toMatchObject({ status: "unknown" });
    expect((await ports.conversations.findById(conv.id, ORG))?.lastMessageAt).toEqual(T0);
  });

  it("un mensaje entrante fija la hora de la conversación a su marca, como antes", async () => {
    const { ports, deps } = setup(undefined, false);
    const res = await ingestInbound(
      { event: inboundEvent(), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    );
    if (!res.ok) throw new Error("la ingesta debía aceptarse");
    expect((await ports.conversations.findById(res.value.conversationId!, ORG))?.lastMessageAt).toEqual(T0);
  });
});

describe("ingestInbound: dos mensajes intercalados en la misma conversación (D97)", () => {
  it("el segundo mensaje no pierde la no leída ni repite el seq del primero", async () => {
    const ports = emptyPorts();
    const conv = newConversation({ identityId: channelIdentityId(ORG, "34600000001"), version: 0, lastSeq: 0, unreadCount: 0 });
    await ports.conversations.save(conv);
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
    const buscar = ports.conversations.findByChannelIdentity.bind(ports.conversations);
    let intercalado = false;
    // El primer mensaje lee la conversación; antes de escribir, entra el segundo.
    ports.conversations.findByChannelIdentity = async (channelId, identityId) => {
      const snapshot = await buscar(channelId, identityId);
      if (!intercalado) {
        intercalado = true;
        await ingestInbound(
          {
            event: inboundEvent({ providerEventId: "wamid.INT2", providerMessageId: "wamid.INT2" }),
            organizationId: ORG,
            channelId: CHANNEL,
            signatureVerified: true,
          },
          deps,
        );
      }
      return snapshot;
    };

    const primero = await ingestInbound(
      {
        event: inboundEvent({ providerEventId: "wamid.INT1", providerMessageId: "wamid.INT1" }),
        organizationId: ORG,
        channelId: CHANNEL,
        signatureVerified: true,
      },
      deps,
    );
    expect(primero.ok).toBe(true);
    expect(await ports.conversations.findById(conv.id, ORG)).toMatchObject({ unreadCount: 2, lastSeq: 2, version: 2 });
    expect((await ports.messages.findByConversation(conv.id, ORG)).map((m) => m.seq).sort()).toEqual([1, 2]);
  });
});

describe("retryMessage: reintentar un envío fallido", () => {
  it("crea un mensaje nuevo con el mismo texto desde un fallido", async () => {
    const { ports, deps, conv } = setup();
    const failedId = await queuedMessage(deps, conv.id);
    await ports.messages.updateStatus(failedId, ORG, "sending");
    await ports.messages.updateStatus(failedId, ORG, "failed");

    const res = await retryMessage({ organizationId: ORG, messageId: failedId, actorMembershipId: MEMBERSHIP }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const retried = await ports.messages.findById(res.value.messageId, ORG);
    expect(retried).toMatchObject({ status: "queued", body: "Su pedido está listo" });
  });

  it("no reintenta un mensaje que no está fallido", async () => {
    const { deps, conv } = setup();
    const id = await queuedMessage(deps, conv.id);
    const res = await retryMessage({ organizationId: ORG, messageId: id, actorMembershipId: MEMBERSHIP }, deps);
    expect(res).toMatchObject({ ok: false, error: { code: "MESSAGE_NOT_RETRYABLE" } });
  });
});

async function pendingDraft(ports: ReturnType<typeof setup>["ports"], conversationId: string) {
  const id = await ports.aiDrafts.create({
    organizationId: ORG,
    conversationId,
    messageId: null,
    aiRunId: null,
    reason: "respuesta de presupuesto",
    body: "El presupuesto de la mesa es de 450 EUR.",
    actions: null,
    status: "pending",
    decidedByMembershipId: null,
    decidedAt: null,
  });
  return id;
}

describe("approveAiDraft: aprobar o editar y aprobar", () => {
  it("aprobar sin cambios envía el texto de la IA y marca el borrador como approved", async () => {
    const { ports, deps, conv } = setup();
    const draftId = await pendingDraft(ports, conv.id);
    const res = await approveAiDraft({ organizationId: ORG, draftId, editedBody: null, actorMembershipId: MEMBERSHIP }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.edited).toBe(false);
    expect(await ports.messages.findById(res.value.messageId, ORG)).toMatchObject({ authorType: "ai", body: "El presupuesto de la mesa es de 450 EUR." });
    expect(ports.aiDrafts.items.get(draftId)).toMatchObject({ status: "approved", decidedByMembershipId: MEMBERSHIP });
    expect(ports.outbox.items.size).toBe(1);
  });

  it("editar y aprobar envía el texto corregido con autoría humana", async () => {
    const { ports, deps, conv } = setup();
    const draftId = await pendingDraft(ports, conv.id);
    const res = await approveAiDraft({ organizationId: ORG, draftId, editedBody: "El presupuesto de la mesa es de 420 EUR.", actorMembershipId: MEMBERSHIP }, deps);
    expect(res.ok && res.value.edited).toBe(true);
    if (!res.ok) return;
    expect(await ports.messages.findById(res.value.messageId, ORG)).toMatchObject({ authorType: "human", body: "El presupuesto de la mesa es de 420 EUR." });
  });

  it("un borrador ya decidido no se puede aprobar otra vez", async () => {
    const { ports, deps, conv } = setup();
    const draftId = await pendingDraft(ports, conv.id);
    await approveAiDraft({ organizationId: ORG, draftId, editedBody: null, actorMembershipId: MEMBERSHIP }, deps);
    const again = await approveAiDraft({ organizationId: ORG, draftId, editedBody: null, actorMembershipId: MEMBERSHIP }, deps);
    expect(again).toMatchObject({ ok: false, error: { code: "DRAFT_NOT_PENDING" } });
  });

  it("una edición vacía se rechaza y el borrador sigue pendiente", async () => {
    const { ports, deps, conv } = setup();
    const draftId = await pendingDraft(ports, conv.id);
    const res = await approveAiDraft({ organizationId: ORG, draftId, editedBody: "  ", actorMembershipId: MEMBERSHIP }, deps);
    expect(res).toMatchObject({ ok: false, error: { code: "EMPTY_BODY" } });
    expect(ports.aiDrafts.items.get(draftId)?.status).toBe("pending");
  });

  it("un borrador inexistente o de otra organización no se encuentra", async () => {
    const { deps } = setup();
    const res = await approveAiDraft({ organizationId: ORG, draftId: "x", editedBody: null, actorMembershipId: MEMBERSHIP }, deps);
    expect(res).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});

describe("rejectAiDraft: rechazar borrador", () => {
  it("marca el borrador como rechazado sin crear mensaje ni envío", async () => {
    const { ports, deps, conv } = setup();
    const draftId = await pendingDraft(ports, conv.id);
    const res = await rejectAiDraft({ organizationId: ORG, draftId, actorMembershipId: MEMBERSHIP }, deps);
    expect(res.ok).toBe(true);
    expect(ports.aiDrafts.items.get(draftId)).toMatchObject({ status: "rejected", decidedByMembershipId: MEMBERSHIP });
    expect(ports.messages.items.size).toBe(0);
    expect(ports.outbox.items.size).toBe(0);
  });

  it("no rechaza un borrador ya aprobado", async () => {
    const { ports, deps, conv } = setup();
    const draftId = await pendingDraft(ports, conv.id);
    await approveAiDraft({ organizationId: ORG, draftId, editedBody: null, actorMembershipId: MEMBERSHIP }, deps);
    const res = await rejectAiDraft({ organizationId: ORG, draftId, actorMembershipId: MEMBERSHIP }, deps);
    expect(res).toMatchObject({ ok: false, error: { code: "DRAFT_NOT_PENDING" } });
  });
});
