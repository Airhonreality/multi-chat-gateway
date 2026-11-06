import { describe, expect, it } from "vitest";
import { applyDeliveryStatus, relayOutbox, type Message } from "../src";
import { ok } from "../src/ports";
import { FixedClock, SequentialIds, T0, emptyPorts, ORG } from "./fakes";

/*
 * Carrera entre el webhook de estados y el relay: el proveedor notifica un recibo mientras el relay
 * todavía envía el mensaje (estado `sending`, sin wamid). El recibo debe quedar pendiente y
 * aplicarse cuando el relay guarda el wamid, respetando la máquina de estados.
 */

const CONV = "a0000000-0000-4000-8000-000000000001";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const WAMID = "wamid.RACE-1";

const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

type Receipt = { status: "sent" | "delivered" | "read" | "failed"; minutes: number; org?: string; wamid?: string; errorCode?: string };

/** Canal que entrega los recibos durante `send`, antes de devolver el wamid al relay. */
function racingChannel(ports: ReturnType<typeof emptyPorts>, receipts: Receipt[], outcomes: string[]) {
  return {
    send: async () => {
      for (const r of receipts) {
        const res = await applyDeliveryStatus(
          {
            organizationId: r.org ?? ORG,
            providerMessageId: r.wamid ?? WAMID,
            status: r.status,
            occurredAt: at(r.minutes),
            errorCode: r.errorCode ?? null,
          },
          ports,
        );
        if (res.ok) outcomes.push(res.value.outcome);
      }
      return ok({ providerMessageId: WAMID });
    },
  };
}

async function setup(): Promise<{ ports: ReturnType<typeof emptyPorts>; message: Message }> {
  const ports = emptyPorts();
  const message: Message = {
    id: "b0000000-0000-4000-8000-0000000000aa",
    organizationId: ORG,
    conversationId: CONV,
    seq: 3,
    direction: "outbound",
    authorType: "human",
    authorMembershipId: null,
    aiRunId: null,
    contentType: "text",
    body: "Su pedido está listo",
    content: { type: "text", text: "Su pedido está listo" },
    status: "queued",
    providerMessageId: null,
    clientRef: "client-race-1",
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    createdAt: T0,
  };
  await ports.messages.save(message);
  await ports.outbox.insert({
    organizationId: ORG,
    aggregateType: "message",
    aggregateId: message.id,
    kind: "message.send",
    payload: { schemaVersion: 1, conversationId: CONV, clientRef: message.clientRef, content: message.content },
    dedupeKey: `message.send:${message.id}`,
    status: "pending",
    attempts: 0,
    nextAttemptAt: T0,
    claimedBy: null,
    claimedUntil: null,
    lastError: null,
  });
  return { ports, message };
}

/** Relay con un canal que entrega `receipts` durante el envío. Devuelve los resultados del webhook. */
async function relayWith(ports: ReturnType<typeof emptyPorts>, receipts: Receipt[]): Promise<string[]> {
  const outcomes: string[] = [];
  const res = await relayOutbox(
    { workerId: "race", limit: 10 },
    { ...ports, clock: new FixedClock(T0), ids: new SequentialIds(), channel: racingChannel(ports, receipts, outcomes) as never },
  );
  if (!res.ok) throw new Error(res.error.message);
  return outcomes;
}

describe("recibos que llegan antes que el wamid (carrera webhook y relay)", () => {
  it("un delivered que llega antes del wamid no se pierde: queda pendiente y el relay lo aplica", async () => {
    const { ports, message } = await setup();
    const outcomes = await relayWith(ports, [{ status: "delivered", minutes: 1 }]);
    expect(outcomes).toEqual(["pending"]);
    const stored = await ports.messages.findById(message.id, ORG);
    expect(stored).toMatchObject({ status: "delivered", providerMessageId: WAMID });
    expect(stored?.deliveredAt?.getTime()).toBe(at(1).getTime());
    expect(ports.messages.pending).toEqual([]);
  });

  it("read y delivered llegados en orden inverso se aplican en orden de occurredAt", async () => {
    const { ports, message } = await setup();
    await relayWith(ports, [
      { status: "read", minutes: 2 },
      { status: "delivered", minutes: 1 },
    ]);
    const stored = await ports.messages.findById(message.id, ORG);
    expect(stored).toMatchObject({ status: "read" });
    expect(stored?.deliveredAt?.getTime()).toBe(at(1).getTime());
    expect(stored?.readAt?.getTime()).toBe(at(2).getTime());
  });

  it("un failed pendiente posterior a delivered no retrocede el estado (máquina de estados)", async () => {
    const { ports, message } = await setup();
    await relayWith(ports, [
      { status: "delivered", minutes: 1 },
      { status: "failed", minutes: 2, errorCode: "131026" },
    ]);
    const stored = await ports.messages.findById(message.id, ORG);
    expect(stored).toMatchObject({ status: "delivered", error: null });
  });

  it("un recibo repetido antes del wamid se guarda una sola vez y se aplica una vez", async () => {
    const { ports, message } = await setup();
    const outcomes = await relayWith(ports, [
      { status: "delivered", minutes: 1 },
      { status: "delivered", minutes: 1 },
    ]);
    expect(outcomes).toEqual(["pending", "pending"]);
    expect(ports.messages.pending).toEqual([]);
    expect((await ports.messages.findById(message.id, ORG))?.status).toBe("delivered");
  });

  it("un recibo de otra organización con el mismo wamid no se aplica y queda pendiente en su organización", async () => {
    const { ports, message } = await setup();
    await relayWith(ports, [{ status: "read", minutes: 1, org: OTHER_ORG }]);
    expect((await ports.messages.findById(message.id, ORG))?.status).toBe("sent");
    expect(ports.messages.pending).toEqual([
      expect.objectContaining({ organizationId: OTHER_ORG, providerMessageId: WAMID }),
    ]);
  });

  it("un recibo para un wamid que nunca llega queda guardado sin tocar otros mensajes", async () => {
    const { ports, message } = await setup();
    const orphan = await applyDeliveryStatus(
      { organizationId: ORG, providerMessageId: "wamid.HUERFANO", status: "read", occurredAt: at(1), errorCode: null },
      ports,
    );
    expect(orphan.ok && orphan.value.outcome).toBe("pending");
    await relayWith(ports, [{ status: "sent", minutes: 0 }]);
    expect((await ports.messages.findById(message.id, ORG))?.status).toBe("sent");
    expect(ports.messages.pending).toEqual([
      expect.objectContaining({ providerMessageId: "wamid.HUERFANO" }),
    ]);
  });

  it("un recibo que llega después del wamid se aplica directamente, sin pendientes", async () => {
    const { ports, message } = await setup();
    await relayWith(ports, []);
    const late = await applyDeliveryStatus(
      { organizationId: ORG, providerMessageId: WAMID, status: "read", occurredAt: at(3), errorCode: null },
      ports,
    );
    expect(late.ok && late.value).toMatchObject({ outcome: "applied", status: "read" });
    expect(ports.messages.pending).toEqual([]);
    expect((await ports.messages.findById(message.id, ORG))?.status).toBe("read");
  });
});
