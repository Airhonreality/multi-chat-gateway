import { describe, expect, it } from "vitest";
import {
  applyDeliveryStatus,
  nextDeliveryStatus,
  type Message,
} from "../src";
import { FakeConversations, FakeMessages, ORG, T0, newConversation } from "./fakes";

const CONV = "a0000000-0000-4000-8000-000000000001";
const WAMID = "wamid.HBgLOUT001";

function outbound(over: Partial<Message> = {}): Message {
  return {
    id: "b0000000-0000-4000-8000-000000000001",
    organizationId: ORG,
    conversationId: CONV,
    seq: 2,
    direction: "outbound",
    authorType: "ai",
    authorMembershipId: null,
    aiRunId: null,
    contentType: "text",
    body: "Le atendemos en breve.",
    content: { type: "text", text: "Le atendemos en breve." },
    status: "sent",
    providerMessageId: WAMID,
    clientRef: "client-ref-1",
    error: null,
    sentAt: T0,
    deliveredAt: null,
    readAt: null,
    createdAt: T0,
    ...over,
  };
}

const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

function setup(message: Message = outbound()) {
  const receipts = new FakeMessages();
  receipts.items.set(message.id, message);
  // La cadena de recibos avanza la hora de la conversación (C8), así que la unidad de trabajo entrega conversations.
  const conversations = new FakeConversations();
  const apply = (status: "sent" | "delivered" | "read" | "failed", minutes = 1, errorCode: string | null = null) =>
    applyDeliveryStatus(
      { organizationId: ORG, providerMessageId: WAMID, status, occurredAt: at(minutes), errorCode },
      { receipts, uow: { run: (fn: (r: unknown) => Promise<unknown>) => fn({ receipts, conversations }) } as never },
    );
  return { receipts, apply, message };
}

describe("nextDeliveryStatus: avance monótono", () => {
  it.each([
    ["sent", "delivered", "delivered"],
    ["delivered", "read", "read"],
    ["sent", "read", "read"],
    ["unknown", "sent", "sent"],
    ["sending", "sent", "sent"],
  ] as const)("%s + %s -> %s", (current, incoming, expected) => {
    expect(nextDeliveryStatus(current, incoming)).toBe(expected);
  });

  it.each([
    ["read", "delivered"],
    ["read", "sent"],
    ["delivered", "sent"],
    ["sent", "sent"],
    ["delivered", "delivered"],
    ["read", "read"],
    ["unknown", "delivered"],
  ] as const)("%s + %s no aplica (null)", (current, incoming) => {
    expect(nextDeliveryStatus(current, incoming)).toBeNull();
  });

  it("failed aplica mientras el mensaje no está entregado y se ignora después de delivered o read", () => {
    expect(nextDeliveryStatus("sent", "failed")).toBe("failed");
    expect(nextDeliveryStatus("unknown", "failed")).toBe("failed");
    expect(nextDeliveryStatus("delivered", "failed")).toBeNull();
    expect(nextDeliveryStatus("read", "failed")).toBeNull();
    expect(nextDeliveryStatus("failed", "failed")).toBeNull();
  });
});

describe("applyDeliveryStatus", () => {
  it("sent -> delivered -> read se aplica en orden y marca las fechas", async () => {
    const { receipts, apply, message } = setup();

    const d = await apply("delivered", 1);
    expect(d.ok && d.value).toMatchObject({ outcome: "applied", status: "delivered", messageId: message.id, conversationId: CONV });
    expect(receipts.items.get(message.id)).toMatchObject({ status: "delivered", deliveredAt: at(1) });

    const r = await apply("read", 2);
    expect(r.ok && r.value).toMatchObject({ outcome: "applied", status: "read" });
    expect(receipts.items.get(message.id)).toMatchObject({ status: "read", deliveredAt: at(1), readAt: at(2) });
  });

  it("read -> delivered no retrocede y no cambia el mensaje", async () => {
    const { receipts, apply, message } = setup(outbound({ status: "read", deliveredAt: at(1), readAt: at(2) }));

    const late = await apply("delivered", 5);
    expect(late.ok && late.value).toMatchObject({ outcome: "unchanged", status: "read" });
    expect(receipts.items.get(message.id)).toMatchObject({ status: "read", readAt: at(2) });
  });

  it("un recibo repetido no duplica ni cambia las marcas de tiempo", async () => {
    const { receipts, apply, message } = setup();
    await apply("delivered", 1);
    const again = await apply("delivered", 9);
    expect(again.ok && again.value.outcome).toBe("unchanged");
    expect(receipts.items.get(message.id)?.deliveredAt).toEqual(at(1));
  });

  it("un estado de un mensaje desconocido se guarda como pendiente y no falla", async () => {
    const receipts = new FakeMessages();
    const res = await applyDeliveryStatus(
      { organizationId: ORG, providerMessageId: "wamid.NO-EXISTE", status: "read", occurredAt: T0, errorCode: null },
      { uow: { run: (fn: (r: unknown) => Promise<unknown>) => fn({ receipts }) } as never },
    );
    expect(res).toEqual({ ok: true, value: { outcome: "pending", messageId: null, conversationId: null, status: null } });
    expect(receipts.pending).toHaveLength(1);
  });

  it("un mensaje de otra organización no se encuentra", async () => {
    const { receipts, message } = setup();
    const res = await applyDeliveryStatus(
      {
        organizationId: "22222222-2222-4222-8222-222222222222",
        providerMessageId: WAMID,
        status: "delivered",
        occurredAt: T0,
        errorCode: null,
      },
      { receipts, uow: { run: (fn: (r: unknown) => Promise<unknown>) => fn({ receipts }) } as never },
    );
    expect(res.ok && res.value.outcome).toBe("pending");
    expect(receipts.items.get(message.id)?.status).toBe("sent");
  });

  it("failed marca el mensaje como fallido con el código del proveedor, visible para la UI", async () => {
    const { receipts, apply, message } = setup();
    const res = await apply("failed", 1, "131026");
    expect(res.ok && res.value).toMatchObject({ outcome: "applied", status: "failed" });
    const stored = receipts.items.get(message.id);
    expect(stored?.status).toBe("failed");
    expect(stored?.error).toMatchObject({ code: "131026", retryable: false });
  });

  it("failed llegado después de delivered se ignora", async () => {
    const { receipts, apply, message } = setup();
    await apply("delivered", 1);
    const late = await apply("failed", 2, "131026");
    expect(late.ok && late.value.outcome).toBe("unchanged");
    expect(receipts.items.get(message.id)).toMatchObject({ status: "delivered", error: null });
  });

  it("un recibo sobre un mensaje entrante no se aplica", async () => {
    const inbound = outbound({ direction: "inbound", authorType: "contact", status: "received" });
    const { receipts, apply, message } = setup(inbound);
    const res = await apply("read", 1);
    expect(res.ok && res.value.outcome).toBe("ignored");
    expect(receipts.items.get(message.id)?.status).toBe("received");
  });
});

describe("C8: un recibo que lleva el envío a fallido mueve la hora de la conversación (D95)", () => {
  it("la conversación avanza al instante de creación del mensaje, sin tocar su versión", async () => {
    const antes = new Date(T0.getTime() - 3 * 3_600_000);
    const creado = new Date(T0.getTime() - 60_000);
    const receipts = new FakeMessages();
    const msg = outbound({ createdAt: creado });
    receipts.items.set(msg.id, msg);
    const conversations = new FakeConversations();
    await conversations.save(newConversation({ lastMessageAt: antes, version: 4 }));

    const res = await applyDeliveryStatus(
      { organizationId: ORG, providerMessageId: WAMID, status: "failed", occurredAt: at(1), errorCode: "PERMANENT" },
      { receipts, uow: { run: (fn: (r: unknown) => Promise<unknown>) => fn({ receipts, conversations }) } as never },
    );
    expect(res.ok && res.value.outcome).toBe("applied");
    const conv = await conversations.findById(CONV, ORG);
    expect(conv?.lastMessageAt).toEqual(creado);
    expect(conv?.version).toBe(4);
  });
});

describe("C8: la ruta de recibos no retrocede la hora de la conversación (D97)", () => {
  it("un recibo de fallo sobre un mensaje antiguo deja la hora más reciente de la conversación", async () => {
    const reciente = new Date(T0.getTime() + 3_600_000);
    const receipts = new FakeMessages();
    const msg = outbound({ createdAt: new Date(T0.getTime() - 60_000) });
    receipts.items.set(msg.id, msg);
    const conversations = new FakeConversations();
    await conversations.save(newConversation({ lastMessageAt: reciente }));

    await applyDeliveryStatus(
      { organizationId: ORG, providerMessageId: WAMID, status: "failed", occurredAt: at(1), errorCode: "PERMANENT" },
      { receipts, uow: { run: (fn: (r: unknown) => Promise<unknown>) => fn({ receipts, conversations }) } as never },
    );
    expect((await conversations.findById(CONV, ORG))?.lastMessageAt).toEqual(reciente);
  });
});
