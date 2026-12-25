import type { ChannelPort, Clock, SendContext } from "@agency/core";
import { err, ok, type Result } from "@agency/core";
import { ChannelCapabilities, type InboundEventV1, type OutboundMessageV1, type SendError } from "@agency/contracts";
import type { z } from "zod";
import type { GatewayCommandStore } from "./command-store";
import {
  GATEWAY_PATHS,
  GatewayEnvelope,
  gatewayIdFromHeaders,
  verifyGatewayRequest,
  CODIGO_LIMITE_ENVIO,
  type GatewayVerifyFailure,
} from "./protocol";

/** Capacidades declaradas del canal Baileys (docs/03 §7.3). Solo lo que el gateway implementa. */
export const BAILEYS_GATEWAY_CAPABILITIES: ChannelCapabilities = ChannelCapabilities.parse({
  maxTextLength: 4096,
  supportsTemplates: false,
  // Sin ventana de 24 h: WhatsApp Web no la aplica, pero tampoco la garantiza (ver doc 03 §7.3).
  customerWindowHours: null,
  supportsMedia: [],
  supportsTyping: false,
  supportsReadReceipts: false,
  // El gateway reporta el id que devuelve el socket; no hay confirmación de entrega por webhook.
  deliveryGuarantee: "provider-ack",
  // Sin clave de idempotencia en el protocolo de WhatsApp Web: el núcleo no reintenta a ciegas.
  idempotentSend: false,
});

/** Secretos que verifican una petición del gateway (docs/06 §2.2: `gateway.<id>.shared_secret`). */
export interface BaileysGatewaySecrets {
  gatewayId: string;
  sharedSecret: string;
}

/** Destino de un envío: canal, gateway y JID del contacto. Lo resuelve el composition root desde la base. */
export interface BaileysTarget {
  organizationId: string;
  channelId: string;
  gatewayId: string;
  jid: string;
}

export interface BaileysChannelOptions {
  store: GatewayCommandStore;
  clock: Clock;
  /** Resuelve la conversación a su destino de WhatsApp. null si el hilo no tiene uno. */
  resolveTarget: (ctx: { organizationId: string; conversationId: string }) => Promise<BaileysTarget | null>;
  /** Espera del acuse. Por defecto 25 s: el gateway reclama cada pocos segundos. */
  ackTimeoutMs?: number;
  /** Intervalo de consulta del acuse. */
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export type BaileysSendOutcome = Result<{ providerMessageId: string | null }, SendError>;

const DEFAULT_ACK_TIMEOUT_MS = 25_000;
const DEFAULT_POLL_MS = 250;

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Canal `baileys-gateway` del lado del núcleo (docs/05, F2 ítem 4).
 *
 * - Envío: escribe un comando con id = clientRef y espera su acuse hasta `ackTimeoutMs`.
 *   · acuse `sent` -> providerMessageId.
 *   · acuse `not_sent` -> error permanente (el destinatario no es válido; no se envió).
 *   · acuse `unknown`, o espera agotada con el comando ya entregado -> resultado desconocido
 *     (providerMessageId null). El relay deja el mensaje en `unknown` y no lo reenvía.
 *   · espera agotada con el comando aún `queued` -> se cancela antes de que el gateway lo vea, y
 *     también es resultado desconocido: el operador decide, nunca hay reenvío automático.
 * - Recepción: verifica la firma (HMAC + anti-replay) con el secreto del gateway.
 */
export class BaileysGatewayChannel implements ChannelPort {
  readonly id = "baileys-gateway" as const;
  readonly capabilities = BAILEYS_GATEWAY_CAPABILITIES;
  private readonly store: GatewayCommandStore;
  private readonly clock: Clock;
  private readonly resolveTarget: BaileysChannelOptions["resolveTarget"];
  private readonly ackTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: BaileysChannelOptions) {
    this.store = options.store;
    this.clock = options.clock;
    this.resolveTarget = options.resolveTarget;
    this.ackTimeoutMs = options.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS;
    this.sleep = options.sleep ?? realSleep;
  }

  verifyInbound(
    req: { headers: Record<string, string>; body: string },
    secrets: BaileysGatewaySecrets,
  ): { ok: true } | { ok: false; code: GatewayVerifyFailure | "GATEWAY_MISMATCH" } {
    if (!secrets.gatewayId || !secrets.sharedSecret) return { ok: false, code: "MISSING_HEADERS" };
    const result = verifyGatewayRequest({
      headers: req.headers,
      method: "POST",
      path: GATEWAY_PATHS.events,
      body: req.body,
      secret: secrets.sharedSecret,
      now: this.clock.now().getTime(),
    });
    if (!result.ok) return result;
    if (gatewayIdFromHeaders(req.headers) !== secrets.gatewayId) return { ok: false, code: "GATEWAY_MISMATCH" };
    return { ok: true };
  }

  /** Solo los eventos entrantes producen eventos de canal; los de salud se tratan en el composition root. */
  parseInbound(payload: unknown): { ok: true; events: InboundEventV1[] } | { ok: false; errors: z.ZodIssue[] } {
    const parsed = GatewayEnvelope.safeParse(payload);
    if (!parsed.success) return { ok: false, errors: parsed.error.issues };
    return parsed.data.kind === "inbound" ? { ok: true, events: [parsed.data.event] } : { ok: true, events: [] };
  }

  async send(msg: OutboundMessageV1, ctx: SendContext): Promise<BaileysSendOutcome> {
    if (msg.content.type !== "text") {
      return permanentError("PERMANENT", `tipo de contenido no soportado en baileys-gateway: ${msg.content.type}`);
    }
    const text = msg.content.text;
    if (text.length > this.capabilities.maxTextLength) return permanentError("PERMANENT", "texto mayor que el límite del canal");

    const target = await this.resolveTarget({ organizationId: ctx.organizationId, conversationId: ctx.conversationId });
    if (!target) return permanentError("INVALID_NUMBER", "la conversación no tiene destinatario de WhatsApp");

    // Un reintento tras un límite (RATE_LIMITED) necesita un comando nuevo: el anterior ya está rechazado.
    let id = msg.clientRef;
    const previo = await this.store.find(id, target.organizationId);
    if (previo?.status === "rejected" && previo.errorCode === CODIGO_LIMITE_ENVIO) id = globalThis.crypto.randomUUID();
    await this.store.enqueue({
      id,
      organizationId: target.organizationId,
      channelId: target.channelId,
      gatewayId: target.gatewayId,
      jid: target.jid,
      text,
      now: this.clock.now(),
    });

    const deadline = this.clock.now().getTime() + this.ackTimeoutMs;
    for (;;) {
      const record = await this.store.find(id, target.organizationId);
      if (record) {
        if (record.status === "sent") return ok({ providerMessageId: record.providerMessageId });
        if (record.status === "rejected" && record.errorCode === CODIGO_LIMITE_ENVIO) {
          return err({ code: "RATE_LIMITED", message: "WhatsApp limitó los envíos; se reintenta más tarde", retryable: true });
        }
        if (record.status === "rejected") return permanentError("INVALID_NUMBER", "el gateway rechazó el destinatario");
        if (record.status === "unknown" || record.status === "cancelled") return ok({ providerMessageId: null });
      }
      if (this.clock.now().getTime() >= deadline) break;
      await this.sleep(this.pollIntervalMs);
    }

    // Sin acuse a tiempo. Si el gateway aún no lo reclamó, se cancela: no llegará a salir.
    await this.store.cancelIfQueued(id, target.organizationId, this.clock.now());
    return ok({ providerMessageId: null });
  }
}

function permanentError(code: SendError["code"], message: string): BaileysSendOutcome {
  return err({ code, message, retryable: false });
}
