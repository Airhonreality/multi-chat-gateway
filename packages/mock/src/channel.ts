import type { Clock, ChannelPort, ChannelSecrets, Result, SendContext } from "@agency/core";
import {
  ChannelCapabilities,
  ChannelProvider,
  InboundEventV1,
  OutboundMessageV1,
} from "@agency/contracts";
import { z } from "zod";
import { ControllableClock } from "./clock";

/** Resultado forzado de un envío. "ok" entrega recibo; el resto simula fallos. */
export type ChannelOutcome = "ok" | "transient" | "permanent" | "unknown";

export interface SimulatedChannelConfig {
  capabilities: ChannelCapabilities;
  sendDelayMs?: number;
  /** Probabilidades aleatorias, usadas cuando la cola `outcomes` está vacía. */
  failRate?: number;
  permanentFailRate?: number;
  unknownRate?: number;
  /** Cola determinista: cada envío consume un elemento. Tiene prioridad sobre las tasas. */
  outcomes?: ChannelOutcome[];
  clock?: Clock;
}

export interface SendErrorResult {
  code: string;
  message: string;
  retryable: boolean;
}

export type SimulatedSendResult =
  | { ok: true; value: { providerMessageId: string | null } }
  | { ok: false; error: SendErrorResult };

const HOUR_MS = 60 * 60 * 1000;

export class SimulatedChannel implements ChannelPort {
  readonly id: ChannelProvider = "simulated";
  readonly capabilities: ChannelCapabilities;

  /** Alias de `id` con el nombre que usa la suite de contrato (`provider`). */
  get provider(): ChannelProvider {
    return this.id;
  }

  private config: SimulatedChannelConfig;
  private outcomeQueue: ChannelOutcome[];
  private sentMessages = new Map<string, { providerMessageId: string | null; status: string }>();
  /** Último inbound conocido por conversación; base de la ventana de atención. */
  private lastInboundAt = new Map<string, Date>();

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
    this.outcomeQueue = [...(config.outcomes ?? [])];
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
    const isUnsupported = (e: unknown) =>
      !!e && typeof e === "object" && (e as { type?: unknown }).type === "unsupported";
    const unsupported = arr.filter(isUnsupported);
    const rest = arr.filter((e) => !isUnsupported(e));
    const parsed = z.array(InboundEventV1).safeParse(rest);
    if (!parsed.success) return { ok: false, errors: parsed.error.issues };
    const events: InboundEventV1[] = [...parsed.data];
    for (const u of unsupported) {
      events.push(u as InboundEventV1);
    }
    return { ok: true, events };
  }

  /** Registra un inbound recibido: abre/renueva la ventana de atención de la conversación. */
  recordInbound(conversationId: string, at: Date): void {
    this.lastInboundAt.set(conversationId, new Date(at.getTime()));
  }

  /** true si el envío de texto está dentro de la ventana, o si no hay inbound registrado. */
  isWindowOpen(conversationId: string): boolean {
    const hours = this.capabilities.customerWindowHours;
    if (hours === null || hours === undefined) return true;
    const last = this.lastInboundAt.get(conversationId);
    if (!last) return true;
    const now = (this.config.clock ?? new ControllableClock()).now();
    return now.getTime() - last.getTime() <= hours * HOUR_MS;
  }

  async send(msg: OutboundMessageV1, ctx: SendContext): Promise<SimulatedSendResult> {
    if (this.config.sendDelayMs && this.config.sendDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.config.sendDelayMs));
    }

    if (msg.content.type === "text" && !this.isWindowOpen(ctx.conversationId)) {
      return {
        ok: false,
        error: {
          code: "WINDOW_CLOSED",
          message: "Ventana de atención de 24 h cerrada; se requiere plantilla",
          retryable: false,
        },
      };
    }

    const forced = this.outcomeQueue.shift();
    const outcome = forced ?? this.drawOutcome();

    if (outcome === "permanent") {
      return { ok: false, error: { code: "PERMANENT", message: "Error permanente simulado", retryable: false } };
    }
    if (outcome === "transient") {
      return { ok: false, error: { code: "TRANSIENT", message: "Error transitorio simulado", retryable: true } };
    }

    if (outcome === "unknown") {
      this.sentMessages.set(msg.clientRef, { providerMessageId: null, status: "unknown" });
      return { ok: true, value: { providerMessageId: null } };
    }

    const providerId = `sim-msg-${crypto.randomUUID()}`;
    this.sentMessages.set(msg.clientRef, { providerMessageId: providerId, status: "sent" });
    return { ok: true, value: { providerMessageId: providerId } };
  }

  private drawOutcome(): ChannelOutcome {
    const roll = Math.random();
    const permanent = this.config.permanentFailRate ?? 0;
    const transient = permanent + (this.config.failRate ?? 0);
    const unknown = transient + (this.config.unknownRate ?? 0);
    if (roll < permanent) return "permanent";
    if (roll < transient) return "transient";
    if (roll < unknown) return "unknown";
    return "ok";
  }

  async fetchStatus(providerMessageId: string): Promise<Result<string, string>> {
    for (const v of this.sentMessages.values()) {
      if (v.providerMessageId === providerMessageId) {
        return { ok: true, value: v.status };
      }
    }
    return { ok: false, error: "no encontrado" };
  }

  /**
   * Estado registrado para un clientRef. Permite reconciliar envíos `unknown`,
   * que no tienen providerMessageId.
   */
  statusOf(clientRef: string): string | undefined {
    return this.sentMessages.get(clientRef)?.status;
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
