import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { count, eq } from "drizzle-orm";
import { type DbClient } from "../src/connection";
import { ingestInboundText, type IngestTextInput } from "../src/transactions";
import * as schema from "../src/schema";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/** Idempotencia de ingesta (docs/03 §3, docs/02 §10): un evento externo produce como mucho un mensaje. */
describe("E5: idempotencia de ingesta", () => {
  let client: DbClient;
  let f: ConversationFixture;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
  });

  afterEach(async () => {
    await client.close();
  });

  function event(over: Partial<IngestTextInput> = {}): IngestTextInput {
    return {
      organizationId: f.orgId,
      channelId: f.channelId,
      providerEventId: "wamid-evt-1",
      providerMessageId: "wamid-msg-1",
      externalContactId: f.externalId,
      contactDisplayName: "Cliente",
      text: "¿Cuánto cuesta una mesa?",
      payloadRaw: { raw: true },
      signatureVerified: true,
      ...over,
    };
  }

  async function countMessages(): Promise<number> {
    const [r] = await client.db.select({ n: count() }).from(schema.messages)
      .where(eq(schema.messages.conversationId, f.conversationId));
    return Number(r?.n ?? 0);
  }

  it("el mismo evento procesado dos veces produce un solo mensaje", async () => {
    const first = await ingestInboundText(client.db, event());
    const second = await ingestInboundText(client.db, event());
    expect(first.isDuplicate).toBe(false);
    expect(second.isDuplicate).toBe(true);
    expect(second.eventId).toBe(first.eventId);
    expect(await countMessages()).toBe(1);
  });

  it("el mismo evento llegado en paralelo cinco veces produce un solo mensaje", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => ingestInboundText(client.db, event())));
    expect(results.filter((r) => !r.isDuplicate)).toHaveLength(1);
    expect(await countMessages()).toBe(1);
    const events = await client.db.select().from(schema.inboundEvents).where(eq(schema.inboundEvents.channelId, f.channelId));
    expect(events).toHaveLength(1);
    expect(events[0]!.processedAt).not.toBeNull();
  });

  it("un reintento con otro id de evento pero el mismo mensaje del proveedor no duplica ni consume secuencia", async () => {
    const first = await ingestInboundText(client.db, event({ providerEventId: "evt-a" }));
    const retry = await ingestInboundText(client.db, event({ providerEventId: "evt-b" }));
    expect(retry.isDuplicate).toBe(true);
    expect(retry.messageId).toBe(first.messageId);
    const [conv] = await client.db.select().from(schema.conversations).where(eq(schema.conversations.id, f.conversationId));
    expect(conv!.lastSeq).toBe(1);
  });

  it("eventos distintos del mismo contacto van al mismo hilo con secuencia consecutiva", async () => {
    const a = await ingestInboundText(client.db, event({ providerEventId: "evt-1", providerMessageId: "msg-1" }));
    const b = await ingestInboundText(client.db, event({ providerEventId: "evt-2", providerMessageId: "msg-2", text: "¿Y en roble?" }));
    expect(a.conversationId).toBe(b.conversationId);
    const msgs = await client.db.select().from(schema.messages).where(eq(schema.messages.conversationId, f.conversationId));
    expect(msgs.map((m) => m.seq).sort()).toEqual([1, 2]);
  });

  it("el mismo providerEventId en otro canal es un evento distinto", async () => {
    const otherChannel = randomUUID();
    await client.db.insert(schema.channels).values({
      id: otherChannel,
      organizationId: f.orgId,
      provider: "simulated",
      displayName: "Otro canal",
      externalAccountId: randomUUID(),
      status: "active",
      capabilities: {},
    });
    const a = await ingestInboundText(client.db, event({ providerEventId: "evt-same" }));
    const b = await ingestInboundText(client.db, event({ providerEventId: "evt-same", channelId: otherChannel, providerMessageId: "msg-other" }));
    expect(a.isDuplicate).toBe(false);
    expect(b.isDuplicate).toBe(false);
  });
});
