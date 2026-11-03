import { describe, expect, it } from "vitest";
import { MemoryConversationRepository } from "../src/repos";

describe("E5: concurrencia CAS (version)", () => {
  it("incrementSeqAndVersion rechaza versión obsoleta (CAS fallido)", async () => {
    const repo = new MemoryConversationRepository();

    await repo.save({
      id: "conv-1",
      organizationId: "org-1",
      channelId: "ch-1",
      contactId: null,
      identityId: "id-1",
      automode: "AI_ON",
      automodeReason: null,
      version: 1,
      lastSeq: 1,
      lastMessageAt: new Date(),
      lastInboundAt: new Date(),
      assigneeMembershipId: null,
      status: "open",
      unreadCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Primera actualización con versión correcta (1)
    const result1 = await repo.incrementSeqAndVersion(
      "conv-1",
      "org-1",
      1,
      "AI_ON",
    );
    expect(result1).not.toBeNull();
    expect(result1!.version).toBe(2);
    expect(result1!.lastSeq).toBe(2);

    // Segunda actualización con versión obsoleta (1) debe fallar
    const result2 = await repo.incrementSeqAndVersion(
      "conv-1",
      "org-1",
      1,
      "AI_ON",
    );
    expect(result2).toBeNull();

    // Actualización con versión correcta (2) debe funcionar
    const result3 = await repo.incrementSeqAndVersion(
      "conv-1",
      "org-1",
      2,
      "AI_ON",
    );
    expect(result3).not.toBeNull();
    expect(result3!.version).toBe(3);
  });

  it("incrementSeqAndVersion rechaza cuando automode no es AI_ON", async () => {
    const repo = new MemoryConversationRepository();

    await repo.save({
      id: "conv-2",
      organizationId: "org-1",
      channelId: "ch-1",
      contactId: null,
      identityId: "id-2",
      automode: "HUMAN",
      automodeReason: null,
      version: 1,
      lastSeq: 1,
      lastMessageAt: new Date(),
      lastInboundAt: new Date(),
      assigneeMembershipId: null,
      status: "open",
      unreadCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await repo.incrementSeqAndVersion(
      "conv-2",
      "org-1",
      1,
      "AI_ON",
    );
    expect(result).toBeNull();
  });
});
