import { describe, expect, it, vi } from "vitest";
import { BatchRejectedError, EventBatcher, type BatchItemResult } from "../src/history/batcher";

function setup(results: (items: number[]) => BatchItemResult[] | Promise<BatchItemResult[]>, maxBatch = 3, flushMs = 1000) {
  const sent: number[][] = [];
  const send = vi.fn(async (items: number[]) => {
    sent.push(items);
    return results(items);
  });
  const batcher = new EventBatcher<number>(send, { maxBatch, flushMs });
  return { batcher, sent, send };
}

const allOk = (items: number[]): BatchItemResult[] => items.map(() => ({ ok: true }));

describe("EventBatcher", () => {
  it("envía en cuanto se alcanza el tamaño máximo", async () => {
    vi.useFakeTimers();
    const { batcher, sent } = setup(allOk, 3, 1000);
    const promises = [1, 2, 3].map((n) => batcher.add(n));
    await Promise.all(promises);
    expect(sent).toEqual([[1, 2, 3]]);
    vi.useRealTimers();
  });

  it("envía lo pendiente al expirar el temporizador", async () => {
    vi.useFakeTimers();
    const { batcher, sent } = setup(allOk, 100, 250);
    const p = batcher.add(7);
    vi.advanceTimersByTime(250);
    await p;
    expect(sent).toEqual([[7]]);
    vi.useRealTimers();
  });

  it("empareja resultados por posición aunque haya ids repetidos", async () => {
    const { batcher } = setup(() => [{ ok: true }, { ok: false, code: "SCOPE_MISMATCH" }], 2, 1000);
    const a = batcher.add(1);
    const b = batcher.add(1);
    await expect(a).resolves.toBeUndefined();
    await expect(b).rejects.toBeInstanceOf(BatchRejectedError);
    await expect(b).rejects.toMatchObject({ code: "SCOPE_MISMATCH" });
  });

  it("rechaza todo el lote si el envío falla (red o 403)", async () => {
    const boom = new Error("red");
    const { batcher } = setup(() => Promise.reject(boom), 2, 1000);
    const results = await Promise.allSettled([batcher.add(1), batcher.add(2)]);
    expect(results.every((r) => r.status === "rejected" && r.reason === boom)).toBe(true);
  });

  it("rechaza el lote si la respuesta no trae un resultado por elemento", async () => {
    const { batcher } = setup(() => [{ ok: true }], 2, 1000);
    const results = await Promise.allSettled([batcher.add(1), batcher.add(2)]);
    expect(results.every((r) => r.status === "rejected" && r.reason instanceof BatchRejectedError)).toBe(true);
  });

  it("serializa los lotes: el siguiente no empieza hasta que termina el anterior", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { batcher } = setup(async (items) => {
      order.push(`start:${items.join(",")}`);
      if (items[0] === 1) await gate;
      order.push(`end:${items.join(",")}`);
      return items.map(() => ({ ok: true }));
    }, 1, 1000);
    const first = batcher.add(1);
    const second = batcher.add(2);
    await new Promise((r) => setTimeout(r, 5));
    expect(order).toEqual(["start:1"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["start:1", "end:1", "start:2", "end:2"]);
  });

  it("drain envía todo lo pendiente y espera a que termine", async () => {
    const { batcher, sent } = setup(allOk, 100, 60_000);
    const p1 = batcher.add(1);
    const p2 = batcher.add(2);
    await batcher.drain();
    await Promise.all([p1, p2]);
    expect(sent).toEqual([[1, 2]]);
    expect(batcher.pending).toBe(0);
  });
});
