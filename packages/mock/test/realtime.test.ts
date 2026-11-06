import { describe, expect, it } from "vitest";
import type { RealtimeEventV1 } from "@agency/contracts";
import { InProcessRealtime, REALTIME_BUFFER_SIZE } from "../src/realtime";

const CHANNEL = "conv:10000000-0000-4000-8000-000000000001";
const ORG = "20000000-0000-4000-8000-000000000001";

function msg(seq: number): RealtimeEventV1 {
  return {
    v: 1,
    type: "message.created",
    organizationId: ORG,
    conversationId: "10000000-0000-4000-8000-000000000001",
    seq,
    correlationId: `c-${seq}`,
    emittedAt: new Date(Date.UTC(2024, 0, 1, 0, 0, seq)).toISOString(),
    payload: { seq },
  };
}

/** Simula un cliente que recibe el stream y se corta tras `take` eventos. */
async function consumeUntilCut(bus: InProcessRealtime, take: number) {
  const received: number[] = [];
  const listener = (e: RealtimeEventV1) => {
    received.push(e.seq!);
  };
  bus.subscribe(CHANNEL, listener);
  // Los eventos ya publicados se reciben solo por replay; aquí solo los vivos.
  return {
    received,
    cut(): void {
      bus.unsubscribe(CHANNEL, listener);
    },
    take,
  };
}

describe("InProcessRealtime: buffer y reproducción por seq", () => {
  it("replaySince devuelve solo los eventos con seq mayor, en orden", async () => {
    const bus = new InProcessRealtime();
    for (const seq of [1, 2, 3, 4, 5]) await bus.publish(CHANNEL, msg(seq));
    const { events, complete } = bus.replaySince(CHANNEL, 2);
    expect(events.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(complete).toBe(true);
  });

  it("un eventos sin seq no se retiene para reproducción", async () => {
    const bus = new InProcessRealtime();
    await bus.publish(CHANNEL, { ...msg(1), seq: undefined, type: "conversation.updated" });
    expect(bus.replaySince(CHANNEL, 0).events).toHaveLength(0);
  });

  it("cliente cortado a mitad: al reconectar con since recibe la secuencia completa sin huecos ni duplicados", async () => {
    const bus = new InProcessRealtime();
    // Antes del corte: 1..3 llegan en vivo y el cliente registra lastSeq = 3.
    const first = await consumeUntilCut(bus, 3);
    for (const seq of [1, 2, 3]) await bus.publish(CHANNEL, msg(seq));
    first.cut();
    expect(first.received).toEqual([1, 2, 3]);

    // Mientras está cortado llegan 4 y 5.
    await bus.publish(CHANNEL, msg(4));
    await bus.publish(CHANNEL, msg(5));

    // Reconexión con since = último seq recibido: replay + vivo, sin solapamiento.
    const lastSeq = first.received.at(-1)!;
    const replay = bus.replaySince(CHANNEL, lastSeq);
    const second: number[] = replay.events.map((e) => e.seq!);
    const live = (e: RealtimeEventV1) => {
      if (e.seq! > (second.at(-1) ?? lastSeq)) second.push(e.seq!);
    };
    bus.subscribe(CHANNEL, live);
    await bus.publish(CHANNEL, msg(6));

    const all = [...first.received, ...second];
    expect(all).toEqual([1, 2, 3, 4, 5, 6]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("si el buffer ya no alcanza a since, lo indica para que el cliente recargue", async () => {
    const bus = new InProcessRealtime();
    for (let seq = 1; seq <= REALTIME_BUFFER_SIZE + 10; seq++) await bus.publish(CHANNEL, msg(seq));
    const { events, complete } = bus.replaySince(CHANNEL, 0);
    expect(events).toHaveLength(REALTIME_BUFFER_SIZE);
    expect(complete).toBe(false);
    expect(events[0]!.seq).toBe(11);
  });

  it("los suscriptores que fallan no detienen la publicación", async () => {
    const bus = new InProcessRealtime();
    const seen: number[] = [];
    bus.subscribe(CHANNEL, () => {
      throw new Error("boom");
    });
    bus.subscribe(CHANNEL, (e) => seen.push(e.seq!));
    await bus.publish(CHANNEL, msg(1));
    expect(seen).toEqual([1]);
  });
});
