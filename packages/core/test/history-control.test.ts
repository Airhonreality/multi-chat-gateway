import { describe, expect, it } from "vitest";
import type { HistoryControlCommand, HistoryProgress } from "@agency/contracts";
import { applyHistoryControl, getHistoryProgress, type HistoryImportPort } from "../src";
import { CHANNEL, FixedClock, ORG, T0 } from "./fakes";

/** Doble del puerto de importación: guarda las órdenes encoladas y un progreso fijo opcional. */
class FakeHistoryImport implements HistoryImportPort {
  progress: HistoryProgress | null = null;
  enqueued: Array<{ organizationId: string; channelId: string; command: HistoryControlCommand; requestedAt: Date }> = [];

  async readProgress(): Promise<HistoryProgress | null> {
    return this.progress;
  }
  async enqueueControl(
    organizationId: string,
    channelId: string,
    command: HistoryControlCommand,
    requestedAt: Date,
  ): Promise<void> {
    this.enqueued.push({ organizationId, channelId, command, requestedAt });
  }
}

const sampleProgress: HistoryProgress = {
  state: "importing",
  messagesImported: 120,
  mediaUploaded: 4,
  mediaUnavailable: 1,
  chatsTotal: 6,
  chatsComplete: 2,
  queuePending: 40,
  queueDead: 0,
  updatedAt: T0.toISOString(),
};

describe("getHistoryProgress", () => {
  it("devuelve null cuando el gateway aún no ha reportado progreso", async () => {
    const res = await getHistoryProgress({ organizationId: ORG, channelId: CHANNEL }, { historyImport: new FakeHistoryImport() });
    expect(res).toEqual({ ok: true, value: null });
  });

  it("devuelve el último progreso reportado", async () => {
    const port = new FakeHistoryImport();
    port.progress = sampleProgress;
    const res = await getHistoryProgress({ organizationId: ORG, channelId: CHANNEL }, { historyImport: port });
    expect(res).toEqual({ ok: true, value: sampleProgress });
  });
});

describe("applyHistoryControl", () => {
  it.each(["pause", "resume", "retry_failed"] as const)("encola la orden %s con la hora del reloj inyectado", async (action) => {
    const port = new FakeHistoryImport();
    const res = await applyHistoryControl(
      { organizationId: ORG, channelId: CHANNEL, command: { action } },
      { historyImport: port, clock: new FixedClock(T0) },
    );

    expect(res).toEqual({ ok: true, value: { action } });
    expect(port.enqueued).toEqual([
      { organizationId: ORG, channelId: CHANNEL, command: { action }, requestedAt: T0 },
    ]);
  });

  it("una orden desconocida se rechaza sin encolar nada", async () => {
    const port = new FakeHistoryImport();
    const res = await applyHistoryControl(
      { organizationId: ORG, channelId: CHANNEL, command: { action: "stop" } },
      { historyImport: port, clock: new FixedClock(T0) },
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("INVALID_INPUT");
    expect(port.enqueued).toHaveLength(0);
  });
});
