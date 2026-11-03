import type { RealtimePort } from "@agency/core";
import type { RealtimeEventV1 } from "@agency/contracts";

type Subscriber = (event: RealtimeEventV1) => void;

/**
 * Realtime en proceso para modo mock.
 * Bus de eventos en memoria con suscriptores por canal.
 */
export class InProcessRealtime implements RealtimePort {
  private subscribers = new Map<string, Set<Subscriber>>();

  async publish(channel: string, event: RealtimeEventV1): Promise<void> {
    const subs = this.subscribers.get(channel);
    if (!subs) return;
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
}
