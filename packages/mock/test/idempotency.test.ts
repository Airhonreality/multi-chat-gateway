import { describe, expect, it } from "vitest";
import { CONVERSATIONS, ORG_CARPINTERIA } from "../src/fixtures";
import { MemoryInboundEventRepository } from "../src/repos";
import { InboundEventV1 } from "@agency/contracts";

describe("E5: idempotencia de ingesta (inbound_events)", () => {
  it("un evento se inserta una sola vez por canal y providerEventId", async () => {
    const repo = new MemoryInboundEventRepository();

    const event: Omit<InboundEventV1, "schemaVersion" | "direction" | "content" | "raw"> & {
      schemaVersion: 1;
      direction: "inbound";
      content: { type: "text"; text: string };
    } = {
      schemaVersion: 1,
      organizationId: "org-1",
      channelId: "ch-1",
      provider: "cloud-api",
      providerEventId: "evt-1",
      providerMessageId: "msg-1",
      externalContactId: "+34600000000",
      contactDisplayName: "Cliente",
      occurredAt: new Date().toISOString(),
      direction: "inbound",
      content: { type: "text", text: "Hola" },
    };

    const first = await repo.insertIdempotent({
      organizationId: event.organizationId,
      channelId: event.channelId,
      providerEventId: event.providerEventId,
      payloadRaw: { raw: true },
      signatureVerified: true,
      receivedAt: new Date(),
    });

    const second = await repo.insertIdempotent({
      organizationId: event.organizationId,
      channelId: event.channelId,
      providerEventId: event.providerEventId,
      payloadRaw: { raw: true },
      signatureVerified: true,
      receivedAt: new Date(),
    });

    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);
    expect(first.id).toBe(second.id);
  });

  it("distintos providerEventId se insertan como eventos distintos", async () => {
    const repo = new MemoryInboundEventRepository();

    const first = await repo.insertIdempotent({
      organizationId: "org-1",
      channelId: "ch-1",
      providerEventId: "evt-1",
      payloadRaw: {},
      signatureVerified: true,
      receivedAt: new Date(),
    });

    const second = await repo.insertIdempotent({
      organizationId: "org-1",
      channelId: "ch-1",
      providerEventId: "evt-2",
      payloadRaw: {},
      signatureVerified: true,
      receivedAt: new Date(),
    });

    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(true);
    expect(first.id).not.toBe(second.id);
  });
});

describe("mock: estado de mensajes visible por conversación", () => {
  it("updateStatus se refleja en findByConversation, no solo en findById", async () => {
    const { MemoryMessageRepository } = await import("../src/repos");
    const repo = new MemoryMessageRepository();
    const id = "b0000000-0000-4000-8000-000000000001";
    await repo.save({
      id,
      organizationId: ORG_CARPINTERIA.id,
      conversationId: CONVERSATIONS[0]!.id,
      seq: 1,
      direction: "outbound",
      authorType: "human",
      authorMembershipId: null,
      aiRunId: null,
      contentType: "text",
      body: "Hola",
      content: { type: "text", text: "Hola" },
      status: "queued",
      providerMessageId: null,
      clientRef: "b0000000-0000-4000-8000-0000000000aa",
      error: null,
      sentAt: null,
      deliveredAt: null,
      readAt: null,
      createdAt: new Date("2024-01-01T00:00:00Z"),
    });
    await repo.updateStatus(id, ORG_CARPINTERIA.id, "sent", "sim-1", null);
    const [listed] = await repo.findByConversation(CONVERSATIONS[0]!.id, ORG_CARPINTERIA.id);
    expect(listed).toMatchObject({ status: "sent", providerMessageId: "sim-1" });
  });
});
