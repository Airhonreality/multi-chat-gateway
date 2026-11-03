import type { ChannelSecrets, SendContext } from "@agency/core";
import type { ChannelPort } from "@agency/core";
import {
  ChannelCapabilities,
  ChannelProvider,
  InboundEventV1,
  MessageStatus,
  OutboundMessageV1,
} from "@agency/contracts";
import { z } from "zod";
import { ControllableClock } from "./clock";

export interface SimulatedChannelConfig {
  capabilities: ChannelCapabilities;
  sendDelayMs?: number;
  failRate?: number;
  permanentFailRate?: number;
  unknownRate?: number;
  clock?: ControllableClock;
}

export class SimulatedChannel implements ChannelPort {
  readonly id: ChannelProvider = "simulated";
  readonly capabilities: ChannelCapabilities;

  private config: SimulatedChannelConfig;
  private sentMessages = new Map<string, { providerMessageId: string | null; status: MessageStatus }>();

  constructor(config: SimulatedChannelConfig) {
    this.capabilities = config.capabilities;
    this.config = {
      sendDelayMs: 500,
      failRate: 0,
      permanentFailRate: 0,
      unknownRate: 0,
      clock: new ControllableClock(),
      ...config,
    };
  }

  verifyInbound(
    req: { headers: Record<string, string>; body: string },
    _secrets: ChannelSecrets,
  ): { ok: true } | { ok: false; code: string } {
    const sig = req.headers["x-hub-signature-256"] ?? "";
    if (!sig || sig === "sha256=tamperado") {
      return { ok: false, code: "SIGNATURE_INVALID" };
    }
    return { ok: true };
  }

  parseInbound(
    payload: unknown,
  ): { ok: true; events: InboundEventV1[] } | { ok: false; errors: z.ZodIssue[] } {
    const arr = Array.isArray(payload) ? payload : [payload];
    const unsupported = arr.filter(
      (e) => e && typeof e === "object" && (e as any).type === "unsupported",
    );
    const rest = arr.filter(
      (e) => !(
        e && typeof e === "object" && (e as any).type === "unsupported"
      ),
    );
    const parsed = z.array(InboundEventV1).safeParse(rest);
    if (!parsed.success) return { ok: false, errors: parsed.error.issues };
    const events = parsed.data.map((e) => e);
    for (const u of unsupported) {
      events.push(u as unknown as InboundEventV1);
    }
    return { ok: true, events };
  }

  async send(
    msg: OutboundMessageV1,
    _ctx: SendContext,
  ): Promise<{ ok: true; value: { providerMessageId: string | null } } | { ok: false; error: { code: string; message: string; retryable: boolean } }> {
    if (this.config.sendDelayMs && this.config.sendDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.config.sendDelayMs));
    }

    const roll = Math.random();

    if (roll < (this.config.permanentFailRate ?? 0)) {
      return { ok: false, error: { code: "PERMANENT", message: "Error permanente simulado", retryable: false } };
    }

    const failRate = this.config.failRate ?? 0;
    if (roll < (this.config.permanentFailRate ?? 0) + failRate) {
      return { ok: false, error: { code: "TRANSIENT", message: "Error transitorio simulado", retryable: true } };
    }

    const unknownRate = this.config.unknownRate ?? 0;
    if (
      roll <
      (this.config.permanentFailRate ?? 0) + failRate + unknownRate
    ) {
      const providerId = `sim-msg-${crypto.randomUUID()}`;
      this.sentMessages.set(msg.clientRef, {
        providerMessageId: providerId,
        status: "unknown",
      });
      return { ok: true, value: { providerMessageId: null } };
    }

    const providerId = `sim-msg-${crypto.randomUUID()}`;
    this.sentMessages.set(msg.clientRef, {
      providerMessageId: providerId,
      status: "sent",
    });
    return { ok: true, value: { providerMessageId: providerId } };
  }

  async fetchStatus?(
    providerMessageId: string,
  ): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
    for (const [, v] of this.sentMessages.entries()) {
      if (v.providerMessageId === providerMessageId) {
        return { ok: true, value: v.status };
      }
    }
    return { ok: false, error: "no encontrado" };
  }

  setFailRate(rate: number): void {
    this.config.failRate = rate;
  }

  setUnknownRate(rate: number): void {
    this.config.unknownRate = rate;
  }

  getSentCount(): number {
    return this.sentMessages.size;
  }
}
