import { describe, expect, it } from "vitest";
import { InProcessRealtime } from "@agency/mock";
import type { RealtimeEventV1 } from "@agency/contracts";
import { createConversationStream } from "./realtime-sse";

/*
 * Flujo SSE de una conversación con avisos de reordenación. Determinista: no hay temporizadores (el heartbeat se
 * desactiva) y el stream se cierra con su AbortSignal; después se drenan las tramas ya encoladas hasta `done`.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "0b1e7c2a-1111-4222-8333-444455556666";
const CANAL = `conv:${CONV}`;

function aviso(type: string, seq?: number): RealtimeEventV1 {
  return {
    v: 1,
    type,
    organizationId: ORG,
    conversationId: CONV,
    ...(seq === undefined ? {} : { seq }),
    correlationId: `corr-${type}-${seq ?? "sin-seq"}`,
    emittedAt: "2026-12-20T10:00:00.000Z",
    payload: { messageId: `m-${seq ?? "x"}` },
  };
}

async function drenar(stream: ReadableStream<Uint8Array>): Promise<string[]> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const tramas: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    tramas.push(decoder.decode(value));
  }
  return tramas;
}

/** Resumen de cada trama con nombre de evento: [tipo, id]. Las tramas sin `event:` (retry, keepalive) se omiten. */
function resumen(tramas: string[]): Array<[string, string | null]> {
  return tramas
    .map((t): [string, string | null] | null => {
      const tipo = /^event: (.+)$/m.exec(t)?.[1];
      if (tipo === undefined) return null;
      const id = /^id: (.+)$/m.exec(t)?.[1] ?? null;
      return [tipo, id];
    })
    .filter((x): x is [string, string | null] => x !== null);
}

describe("SSE de conversación con reordenación", () => {
  it("un aviso message.reordered en vivo llega con su seq de cursor y no repite los avisos anteriores", async () => {
    const bus = new InProcessRealtime();
    await bus.publish(CANAL, aviso("message.created", 1));
    await bus.publish(CANAL, aviso("message.created", 2));

    const abort = new AbortController();
    const stream = createConversationStream({
      bus,
      channel: CANAL,
      since: 0,
      heartbeatMs: 1_000_000_000,
      signal: abort.signal,
    });

    await bus.publish(CANAL, aviso("message.reordered", 3));
    await bus.publish(CANAL, aviso("message.created", 4));
    abort.abort();

    const tramas = await drenar(stream);
    expect(resumen(tramas)).toEqual([
      ["ready", null],
      ["message.created", "1"],
      ["message.created", "2"],
      ["message.reordered", "3"],
      ["message.created", "4"],
    ]);
    // Cada seq se envía una sola vez.
    const ids = resumen(tramas).map(([, id]) => id).filter((id): id is string => id !== null);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("al reconectar con since, el aviso de reordenación guardado en el buffer se reenvía y lo ya visto no vuelve", async () => {
    const bus = new InProcessRealtime();
    await bus.publish(CANAL, aviso("message.created", 1));
    await bus.publish(CANAL, aviso("message.created", 2));
    await bus.publish(CANAL, aviso("message.reordered", 3));
    await bus.publish(CANAL, aviso("message.created", 4));

    const abort = new AbortController();
    const stream = createConversationStream({
      bus,
      channel: CANAL,
      since: 2,
      heartbeatMs: 1_000_000_000,
      signal: abort.signal,
    });
    abort.abort();

    const tramas = await drenar(stream);
    expect(resumen(tramas)).toEqual([
      ["ready", null],
      ["message.reordered", "3"],
      ["message.created", "4"],
    ]);
    expect(tramas.some((t) => t.startsWith("event: resync"))).toBe(false);
  });
});
