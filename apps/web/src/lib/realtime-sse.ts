import type { InProcessRealtime } from "@agency/mock";
import type { AppContainer } from "@/lib/runtime";
import type { RealtimeEventV1 } from "@agency/contracts";

/** Intervalo de los comentarios de keep-alive; evita que los proxies cierren la conexión. */
export const SSE_HEARTBEAT_MS = 15_000;

const CHANNEL_PATTERN = /^conv:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Solo canales de conversación admiten reproducción por seq. */
export function isStreamChannel(value: string | null): value is string {
  return value !== null && CHANNEL_PATTERN.test(value);
}

/**
 * Posición de reanudación: `since` tiene prioridad sobre Last-Event-ID (que el navegador envía
 * solo al reconectar). Devuelve null si el valor no es un entero no negativo.
 */
export function parseSince(sinceParam: string | null, lastEventId: string | null): number | null {
  const raw = sinceParam ?? lastEventId ?? "0";
  if (!/^\d+$/.test(raw)) return null;
  return Number(raw);
}

/**
 * Bus de realtime del contenedor mock. Se comprueba por forma y no con `instanceof`: Next crea
 * una copia del módulo @agency/mock por bundle de ruta, y la clase no coincide entre ellas.
 */
export function realtimeBusOf(container: AppContainer): InProcessRealtime {
  const bus = container.realtime as Partial<InProcessRealtime>;
  if (typeof bus.replaySince !== "function" || typeof bus.subscribe !== "function") {
    throw new Error("[realtime] el contenedor no expone el bus en proceso");
  }
  return container.realtime as InProcessRealtime;
}

export function sseFrame(event: RealtimeEventV1): string {
  const id = event.seq === undefined ? "" : `id: ${event.seq}\n`;
  return `${id}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Stream SSE de un canal de conversación.
 *
 * 1. Reenvía del buffer los eventos con seq > since (si el buffer ya no alcanza, envía `resync`
 *    para que el cliente recargue la conversación completa).
 * 2. Se suscribe en el mismo tick, así que no hay ventana sin suscriptor entre replay y vivo.
 * 3. Descarta cualquier evento vivo con seq <= último enviado: un evento nunca sale dos veces.
 * 4. Al cerrar la conexión (cancel), quita el suscriptor y para el heartbeat.
 */
export function createConversationStream(args: {
  bus: InProcessRealtime;
  channel: string;
  since: number;
  heartbeatMs?: number;
  signal?: AbortSignal;
}): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const heartbeatMs = args.heartbeatMs ?? SSE_HEARTBEAT_MS;
  let cleanup: (() => void) | null = null;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const write = (chunk: string) => {
        if (open) controller.enqueue(encoder.encode(chunk));
      };

      const replay = args.bus.replaySince(args.channel, args.since);
      write("retry: 2000\n\n");
      write(`event: ready\ndata: ${JSON.stringify({ channel: args.channel, since: args.since })}\n\n`);
      if (!replay.complete) {
        write(`event: resync\ndata: ${JSON.stringify({ channel: args.channel })}\n\n`);
      }

      let lastSent = args.since;
      for (const event of replay.events) {
        write(sseFrame(event));
        lastSent = Math.max(lastSent, event.seq ?? lastSent);
      }

      const listener = (event: RealtimeEventV1) => {
        if (event.seq === undefined || event.seq <= lastSent) return;
        write(sseFrame(event));
        lastSent = event.seq;
      };
      args.bus.subscribe(args.channel, listener);
      const timer = setInterval(() => write(": keepalive\n\n"), heartbeatMs);

      const close = () => {
        if (!open) return;
        open = false;
        clearInterval(timer);
        args.bus.unsubscribe(args.channel, listener);
        try {
          controller.close();
        } catch {
          // ya cerrado por el consumidor
        }
      };
      cleanup = close;
      args.signal?.addEventListener("abort", close, { once: true });
    },
    cancel() {
      cleanup?.();
    },
  });
}
