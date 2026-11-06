import { describe, expect, it } from "vitest";
import { AI_RUN_REQUESTED_EVENT, aiRunEventIdOf, ingestInbound, type JobPort } from "../src";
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

/** JobPort que registra los eventos emitidos y puede fallar una vez (cola no disponible). */
class RecordingJobs implements JobPort {
  emitted: Array<{ id: string; name: string; data: unknown }> = [];
  failNext = false;
  async emit(event: { id: string; name: string; data: unknown }): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("cola no disponible");
    }
    this.emitted.push(event);
  }
}

const aiRuns = (jobs: RecordingJobs) => jobs.emitted.filter((e) => e.name === AI_RUN_REQUESTED_EVENT);

function setup(automode: "AI_ON" | "HUMAN") {
  const ports = emptyPorts();
  const clock = new FixedClock(T0);
  const ids = new SequentialIds();
  const jobs = new RecordingJobs();
  const conv = newConversation({
    automode,
    identityId: channelIdentityId(ORG, "34600000001"),
  });
  void ports.conversations.save(conv);
  const deps = { ...ports, clock, ids, jobs };
  const input = { event: inboundEvent(), organizationId: ORG, channelId: CHANNEL, signatureVerified: true };
  return { ports, deps, jobs, input, conv };
}

describe("ingestInbound: disparo de ai.run.requested", () => {
  it("un mensaje entrante con la IA activa emite ai.run.requested una vez, con id determinista por mensaje", async () => {
    const { deps, jobs, input } = setup("AI_ON");
    const res = await ingestInbound(input, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.routedToAi).toBe(true);
    const runs = aiRuns(jobs);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toEqual({
      id: aiRunEventIdOf(res.value.messageId!),
      name: AI_RUN_REQUESTED_EVENT,
      data: { eventKey: aiRunEventIdOf(res.value.messageId!), organizationId: ORG, conversationId: res.value.conversationId },
    });
  });

  it("con la IA desactivada (HUMAN) no emite ai.run.requested", async () => {
    const { deps, jobs, input } = setup("HUMAN");
    const res = await ingestInbound(input, deps);
    expect(res.ok && res.value.routedToAi).toBe(false);
    expect(aiRuns(jobs)).toHaveLength(0);
  });

  it("el reenvío del mismo webhook no emite una segunda vez", async () => {
    const { ports, deps, jobs, input } = setup("AI_ON");
    await ingestInbound(input, deps);
    const replay = await ingestInbound(input, deps);

    expect(replay.ok && replay.value.isDuplicate).toBe(true);
    expect(aiRuns(jobs)).toHaveLength(1);
    expect(ports.messages.items.size).toBe(1);
  });

  it("si la emisión falla, el reintento por reconciliación emite con el mismo id sin crear otro mensaje", async () => {
    const { ports, deps, jobs, input } = setup("AI_ON");
    jobs.failNext = true;
    await expect(ingestInbound(input, deps)).rejects.toThrow("cola no disponible");
    const firstMessageIds = [...ports.messages.items.keys()];
    expect(firstMessageIds).toHaveLength(1);
    expect(aiRuns(jobs)).toHaveLength(0);

    // El evento quedó sin processedAt: el barrido de reconciliación lo reprocesa.
    const resumed = await ingestInbound(input, deps, { resumeUnprocessed: true });
    expect(resumed.ok && resumed.value.isDuplicate).toBe(true);

    const runs = aiRuns(jobs);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.id).toBe(aiRunEventIdOf(firstMessageIds[0]!));
    expect([...ports.messages.items.keys()]).toEqual(firstMessageIds);
    const stored = [...ports.inboundEvents.items.values()][0];
    expect(stored?.processedAt).not.toBeNull();
  });

  it("sin puerto de jobs conectado no falla y no emite", async () => {
    const { deps, input } = setup("AI_ON");
    const res = await ingestInbound(input, { ...deps, jobs: undefined });
    expect(res.ok && res.value.routedToAi).toBe(true);
  });
});
