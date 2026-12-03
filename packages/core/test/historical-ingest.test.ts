import { describe, expect, it } from "vitest";
import { AI_RUN_REQUESTED_EVENT, ingestInbound, type JobPort } from "../src";
import { channelIdentityId } from "../src/identity";
import {
  CHANNEL,
  FixedClock,
  ORG,
  SequentialIds,
  T0,
  emptyPorts,
  inboundEvent,
  newConversation,
} from "./fakes";

class RecordingJobs implements JobPort {
  emitted: Array<{ id: string; name: string; data: unknown }> = [];
  async emit(event: { id: string; name: string; data: unknown }): Promise<void> {
    this.emitted.push(event);
  }
}

function setup(automode: "AI_ON" | "HUMAN") {
  const ports = emptyPorts();
  const jobs = new RecordingJobs();
  const conv = newConversation({ automode, identityId: channelIdentityId(ORG, "34600000001") });
  void ports.conversations.save(conv);
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds(), jobs };
  return { ports, deps, jobs, conv };
}

describe("ingestInbound: mensajes históricos", () => {
  it("un histórico con la IA activa no emite ai.run.requested y se guarda como mensaje", async () => {
    const { ports, deps, jobs } = setup("AI_ON");
    const input = {
      event: { ...inboundEvent(), historical: true },
      organizationId: ORG,
      channelId: CHANNEL,
      signatureVerified: true,
    };
    const res = await ingestInbound(input, deps);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.routedToAi).toBe(false);
    expect(res.value.isDuplicate).toBe(false);
    expect(jobs.emitted.filter((e) => e.name === AI_RUN_REQUESTED_EVENT)).toHaveLength(0);
    expect(ports.messages.items.size).toBe(1);
  });

  it("un histórico no cuenta como no leído ni mueve la fecha de último mensaje", async () => {
    const { ports, deps, conv: before } = setup("HUMAN");
    const input = {
      event: { ...inboundEvent(), historical: true },
      organizationId: ORG,
      channelId: CHANNEL,
      signatureVerified: true,
    };
    const res = await ingestInbound(input, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const after = await ports.conversations.findById(res.value.conversationId!, ORG);
    expect(after?.unreadCount).toBe(before.unreadCount);
    expect(after?.lastMessageAt).toEqual(before.lastMessageAt);
    expect(after?.lastInboundAt).toEqual(before.lastInboundAt);
  });

  it("reimportar el mismo histórico no crea mensajes duplicados", async () => {
    const { ports, deps } = setup("HUMAN");
    const input = {
      event: { ...inboundEvent(), historical: true },
      organizationId: ORG,
      channelId: CHANNEL,
      signatureVerified: true,
    };
    await ingestInbound(input, deps);
    const again = await ingestInbound(input, deps);

    expect(again.ok && again.value.isDuplicate).toBe(true);
    expect(ports.messages.items.size).toBe(1);
  });
});
