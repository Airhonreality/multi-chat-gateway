import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  applyDeliveryStatus,
  ok,
  relayOutbox,
  type Message,
  type ChannelPort,
} from "@agency/core";
import { DevSecretsPort } from "@agency/mock";
import type { DbClient } from "../src/connection";
import { createLiveContainer, type LiveContainer } from "../src/live-container";
import { createConversation } from "./helpers";

/*
 * Carrera entre el webhook de estados y el relay sobre el contenedor live (PGlite o Postgres real).
 * Mismo escenario que packages/core/test/receipts-race.test.ts, pero con transacciones, RLS y el
 * bloqueo por id de proveedor de verdad.
 */

export interface RaceFixture {
  client: DbClient;
  close(): Promise<void>;
}

const at = (minutes: number) => new Date(Date.UTC(2030, 0, 1, 10, minutes));

export async function queueMessageForRace(
  c: LiveContainer,
  orgId: string,
  conversationId: string,
  text: string,
  seq = 1,
): Promise<Message> {
  const id = randomUUID();
  const message: Message = {
    id,
    organizationId: orgId,
    conversationId,
    seq,
    direction: "outbound",
    authorType: "human",
    authorMembershipId: null,
    aiRunId: null,
    contentType: "text",
    body: text,
    content: { type: "text", text },
    status: "queued",
    providerMessageId: null,
    clientRef: randomUUID(),
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    createdAt: new Date(),
  };
  await c.messages.save(message);
  await c.outbox.insert({
    organizationId: orgId,
    aggregateType: "message",
    aggregateId: id,
    kind: "message.send",
    payload: { schemaVersion: 1, conversationId, clientRef: message.clientRef, content: message.content },
    dedupeKey: `message.send:${id}`,
    status: "pending",
    attempts: 0,
    nextAttemptAt: new Date(Date.now() - 60_000),
    claimedBy: null,
    claimedUntil: null,
    lastError: null,
  });
  return message;
}

/** Canal que devuelve `wamidOf(clientRef)` y, antes, entrega los recibos de `receiptsFor`. */
function channelWith(
  c: LiveContainer,
  orgId: string,
  receiptsFor: (clientRef: string) => Array<{ status: "delivered" | "read" | "failed"; minutes: number; delayMs?: number }>,
  wamidOf: (clientRef: string) => string,
): ChannelPort {
  return {
    id: "simulated",
    capabilities: {} as ChannelPort["capabilities"],
    verifyInbound: () => ({ ok: true }),
    parseInbound: () => ({ ok: true, events: [] }),
    send: async (msg) => {
      const wamid = wamidOf(msg.clientRef);
      for (const r of receiptsFor(msg.clientRef)) {
        await applyDeliveryStatus(
          { organizationId: orgId, providerMessageId: wamid, status: r.status, occurredAt: at(r.minutes), errorCode: null },
          c,
        );
      }
      return ok({ providerMessageId: wamid });
    },
  } as unknown as ChannelPort;
}

export function receiptRaceScenarios(
  name: string,
  open: () => Promise<RaceFixture>,
  suite: typeof describe = describe,
): void {
  suite(`recibos antes del wamid con contenedor live: ${name}`, () => {
    it("un delivered que llega antes del wamid queda pendiente y el relay lo aplica al guardar el id", async () => {
      const fx = await open();
      try {
        const conv = await createConversation(fx.client);
        const c = await createLiveContainer({ pglite: fx.client, secrets: new DevSecretsPort() });
        const message = await queueMessageForRace(c, conv.orgId, conv.conversationId, "Su pedido está listo");
        const wamid = `wamid.${message.clientRef}`;
        const channel = channelWith(c, conv.orgId, () => [{ status: "delivered", minutes: 1 }], () => wamid);
        const res = await relayOutbox({ workerId: "race", limit: 10 }, { ...c, channel });
        expect(res.ok).toBe(true);

        const stored = await c.messages.findById(message.id, conv.orgId);
        expect(stored).toMatchObject({ status: "delivered", providerMessageId: wamid });
        expect(stored?.deliveredAt?.getTime()).toBe(at(1).getTime());
        expect(await c.receipts.takePending(conv.orgId, wamid)).toEqual([]);
        await c.close();
      } finally {
        await fx.close();
      }
    });

    it("read antes que delivered: se aplican en orden de occurredAt y no se retrocede", async () => {
      const fx = await open();
      try {
        const conv = await createConversation(fx.client);
        const c = await createLiveContainer({ pglite: fx.client, secrets: new DevSecretsPort() });
        const message = await queueMessageForRace(c, conv.orgId, conv.conversationId, "Gracias");
        const wamid = `wamid.${message.clientRef}`;
        const channel = channelWith(
          c,
          conv.orgId,
          () => [
            { status: "read", minutes: 2 },
            { status: "delivered", minutes: 1 },
            { status: "failed", minutes: 3 },
          ],
          () => wamid,
        );
        await relayOutbox({ workerId: "race", limit: 10 }, { ...c, channel });
        const stored = await c.messages.findById(message.id, conv.orgId);
        expect(stored).toMatchObject({ status: "read", error: null });
        expect(stored?.deliveredAt?.getTime()).toBe(at(1).getTime());
        expect(stored?.readAt?.getTime()).toBe(at(2).getTime());
        await c.close();
      } finally {
        await fx.close();
      }
    });

    it("un recibo pendiente de otra organización con el mismo wamid no se aplica", async () => {
      const fx = await open();
      try {
        const a = await createConversation(fx.client);
        const b = await createConversation(fx.client);
        const c = await createLiveContainer({ pglite: fx.client, secrets: new DevSecretsPort() });
        const message = await queueMessageForRace(c, a.orgId, a.conversationId, "Hola");
        const wamid = `wamid.${message.clientRef}`;
        // La organización B recibe un recibo con el mismo id de proveedor antes de que A lo guarde.
        await applyDeliveryStatus(
          { organizationId: b.orgId, providerMessageId: wamid, status: "read", occurredAt: at(1), errorCode: null },
          c,
        );
        const channel = channelWith(c, a.orgId, () => [], () => wamid);
        await relayOutbox({ workerId: "race", limit: 10 }, { ...c, channel });
        expect((await c.messages.findById(message.id, a.orgId))?.status).toBe("sent");
        expect(await c.receipts.takePending(a.orgId, wamid)).toEqual([]);
        expect(await c.receipts.takePending(b.orgId, wamid)).toHaveLength(1);
        await c.close();
      } finally {
        await fx.close();
      }
    });
  });
}
