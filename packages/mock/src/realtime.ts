import type { RealtimePort } from "@agency/core";
import type { RealtimeEventV1 } from "@agency/contracts";

type Subscriber = (event: RealtimeEventV1) => void;

/** Eventos retenidos por canal para reenviar lo perdido tras una reconexión. */
export const REALTIME_BUFFER_SIZE = 500;

/**
 * Realtime en proceso para modo mock.
 *
 * Bus en memoria con suscriptores por canal y un buffer acotado por canal. El buffer es la
 * "historia" que el stream SSE reenvía cuando el cliente vuelve con `since` (último seq recibido).
 * Solo los eventos con `seq` son reproducibles: el seq identifica la posición en la conversación.
 */
export class InProcessRealtime implements RealtimePort {
  private subscribers = new Map<string, Set<Subscriber>>();
  private buffers = new Map<string, RealtimeEventV1[]>();
  private lastDeliveredAt: Date | null = null;

  /** Instante de la última entrega a al menos un suscriptor (null si nunca). Para /admin/health. */
  lastDelivery(): Date | null {
    return this.lastDeliveredAt;
  }

  async publish(channel: string, event: RealtimeEventV1): Promise<void> {
    if (event.seq !== undefined) this.remember(channel, event);
    const subs = this.subscribers.get(channel);
    if (!subs || subs.size === 0) return;
    this.lastDeliveredAt = new Date();
    for (const fn of subs) {
      try {
        fn(event);
      } catch {
        // errores de suscriptor no detienen la publicación
      }
    }
  }

  async issueToken(_principal: {
    organizationId: string;
    membershipId?: string;
  }): Promise<{ token: string; channel: string }> {
    return { token: "mock-token", channel: "mock" };
  }

  subscribe(channel: string, fn: Subscriber): void {
    if (!this.subscribers.has(channel)) {
      this.subscribers.set(channel, new Set());
    }
    this.subscribers.get(channel)!.add(fn);
  }

  unsubscribe(channel: string, fn: Subscriber): void {
    this.subscribers.get(channel)?.delete(fn);
  }

  subscriberCount(channel: string): number {
    return this.subscribers.get(channel)?.size ?? 0;
  }

  /**
   * Eventos del canal con `seq` mayor que `sinceSeq`, en orden de seq. Si el buffer ya no
   * alcanza a `sinceSeq`, el cliente debe recargar la conversación; `complete` lo indica.
   */
  replaySince(channel: string, sinceSeq: number): { events: RealtimeEventV1[]; complete: boolean } {
    const buffered = this.buffers.get(channel) ?? [];
    const events = buffered
      .filter((e) => (e.seq ?? 0) > sinceSeq)
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    const oldest = buffered.reduce<number | null>(
      (min, e) => (e.seq === undefined ? min : min === null ? e.seq : Math.min(min, e.seq)),
      null,
    );
    // Un hueco entre `sinceSeq` y el primer seq retenido significa que se perdieron eventos.
    const complete = oldest === null || sinceSeq + 1 >= oldest;
    return { events: events.map((e) => ({ ...e })), complete };
  }

  private remember(channel: string, event: RealtimeEventV1): void {
    const list = this.buffers.get(channel) ?? [];
    list.push({ ...event });
    if (list.length > REALTIME_BUFFER_SIZE) list.splice(0, list.length - REALTIME_BUFFER_SIZE);
    this.buffers.set(channel, list);
  }
}
