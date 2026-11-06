import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { channelIdentityId, type Conversation } from "@agency/core";
import { type DbClient } from "../src/connection";
import { DrizzleConversationRepository } from "../src/repositories";
import { ingestInboundText } from "../src/transactions";
import * as schema from "../src/schema";
import { eq } from "drizzle-orm";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/**
 * Identidad de canal: el id externo del proveedor (no uuid) se traduce a un uuid estable
 * (channelIdentityId). La base guarda ese uuid en conversations.identity_id.
 */
describe("identidad de canal: id externo -> uuid estable", () => {
  let client: DbClient;
  let f: ConversationFixture;
  const EXTERNAL = "+34600000000";

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
  });

  afterEach(async () => {
    await client.close();
  });

  function event(providerEventId: string) {
    return {
      organizationId: f.orgId,
      channelId: f.channelId,
      providerEventId,
      providerMessageId: `msg-${providerEventId}`,
      externalContactId: EXTERNAL,
      contactDisplayName: "Cliente",
      text: "Hola",
      payloadRaw: {},
      signatureVerified: true,
    };
  }

  it("el mismo id externo produce el mismo uuid y la base lo acepta como identity_id", async () => {
    const first = await ingestInboundText(client.db, event("evt-a"));
    const second = await ingestInboundText(client.db, event("evt-b"));
    expect(first.isDuplicate).toBe(false);
    expect(second.conversationId).toBe(first.conversationId);

    const [conv] = await client.db
      .select()
      .from(schema.conversations)
      .where(eq(schema.conversations.id, first.conversationId!));
    expect(conv!.identityId).toBe(channelIdentityId(f.orgId, EXTERNAL));
  });

  it("el repositorio guarda y localiza la conversación por el uuid derivado", async () => {
    const repo = new DrizzleConversationRepository(client.db);
    const identityId = channelIdentityId(f.orgId, "+34611111111");
    const now = new Date();
    const conv: Conversation = {
      id: randomUUID(),
      organizationId: f.orgId,
      channelId: f.channelId,
      contactId: null,
      identityId,
      automode: "HUMAN",
      automodeReason: null,
      version: 0,
      lastSeq: 0,
      lastMessageAt: null,
      lastInboundAt: null,
      assigneeMembershipId: null,
      status: "open",
      unreadCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await repo.save(conv);
    expect((await repo.findByChannelIdentity(f.channelId, identityId))?.id).toBe(conv.id);
  });

  it("un id externo no uuid no se puede guardar tal cual en identity_id (motivo del mapeo)", async () => {
    const repo = new DrizzleConversationRepository(client.db);
    const now = new Date();
    await expect(
      repo.save({
        id: randomUUID(),
        organizationId: f.orgId,
        channelId: f.channelId,
        contactId: null,
        identityId: EXTERNAL,
        automode: "HUMAN",
        automodeReason: null,
        version: 0,
        lastSeq: 0,
        lastMessageAt: null,
        lastInboundAt: null,
        assigneeMembershipId: null,
        status: "open",
        unreadCount: 0,
        createdAt: now,
        updatedAt: now,
      }),
    ).rejects.toThrow();
  });
});
