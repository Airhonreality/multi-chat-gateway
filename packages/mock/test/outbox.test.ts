import { describe, expect, it } from "vitest";
import { MemoryOutboxRepository } from "../src/repos";

describe("E6: outbox - reenvío, backoff, estado dead", () => {
  it("un mensaje pendiente se reclama y marca como done", async () => {
    const repo = new MemoryOutboxRepository();

    const id = await repo.insert({
      organizationId: "org-1",
      kind: "message.send",
      dedupeKey: "dedupe-1",
      payload: { text: "Hola" },
      nextAttemptAt: new Date(),
      status: "pending",
      attempts: 0,
    });

    const claimed = await repo.claimPending(10, "worker-1", 60);
    expect(claimed.length).toBe(1);
    expect(claimed[0].id).toBe(id);
    expect(claimed[0].status).toBe("claimed");

    await repo.markDone(id);
    const claimedAgain = await repo.claimPending(10, "worker-1", 60);
    expect(claimedAgain.length).toBe(0);
  });

  it("un mensaje con error transitorio pasa a retry", async () => {
    const repo = new MemoryOutboxRepository();

    const id = await repo.insert({
      organizationId: "org-1",
      kind: "message.send",
      dedupeKey: "dedupe-2",
      payload: { text: "Hola" },
      nextAttemptAt: new Date(),
      status: "pending",
      attempts: 0,
    });

    const claimed1 = await repo.claimPending(10, "worker-1", 60);
    expect(claimed1.length).toBe(1);

    const nextAttempt = new Date(Date.now() + 5000);
    await repo.markRetry(id, nextAttempt, { code: "TRANSIENT" });

    // No se puede reclamar hasta que pase el nextAttemptAt
    const claimed2 = await repo.claimPending(10, "worker-1", 60);
    expect(claimed2.length).toBe(0);
  });

  it("un mensaje con error permanente pasa a dead", async () => {
    const repo = new MemoryOutboxRepository();

    const id = await repo.insert({
      organizationId: "org-1",
      kind: "message.send",
      dedupeKey: "dedupe-3",
      payload: { text: "Hola" },
      nextAttemptAt: new Date(),
      status: "pending",
      attempts: 0,
    });

    await repo.claimPending(10, "worker-1", 60);
    await repo.markDead(id, { code: "PERMANENT", message: "Número inválido" });

    const claimed = await repo.claimPending(10, "worker-1", 60);
    expect(claimed.length).toBe(0);
  });
});
