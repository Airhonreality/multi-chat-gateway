import type { ChannelPort, SendContext } from "@agency/core";
import type {
  ChannelCapabilities,
  ChannelProvider,
  InboundEventV1,
  OutboundMessageV1,
  SendError,
} from "@agency/contracts";
import type { z } from "zod";
import { buildTemplatePayload, buildTextPayload, DEFAULT_GRAPH_BASE_URL, isSupportedOutbound, permanent, postMessage } from "./send";
import { parseWebhook } from "./parse";
import { verifyMetaSignature, type SignatureFailure } from "./signature";
import type { CloudApiConfig, CloudApiSecrets, IgnoredItem, Recipient, StatusUpdate } from "./types";

const WINDOW_MS = 24 * 60 * 60 * 1000;

/** Capacidades reales de este adaptador: solo lo que implementa (docs/03, 7.1; suite de contrato). */
export const CLOUD_API_CAPABILITIES: ChannelCapabilities = {
  maxTextLength: 4096,
  supportsTemplates: true,
  customerWindowHours: 24,
  // Envío de medios e interactivos no implementado en esta etapa; la recepción sí se parsea.
  supportsMedia: [],
  supportsTyping: false,
  supportsReadReceipts: true,
  deliveryGuarantee: "webhook-status",
  idempotentSend: false,
};

export type CloudApiParseResult =
  | { ok: true; events: InboundEventV1[]; statuses: StatusUpdate[]; ignored: IgnoredItem[] }
  | { ok: false; errors: z.ZodIssue[] };

/**
 * Adaptador WhatsApp Cloud API. Envío mediante POST /{apiVersion}/{phone_number_id}/messages
 * con cliente fetch inyectado; recepción y verificación de firma sin red.
 */
export class CloudApiChannel implements ChannelPort {
  readonly id: ChannelProvider = "cloud-api";
  readonly capabilities: ChannelCapabilities = CLOUD_API_CAPABILITIES;

  /** Alias con el nombre que usa la suite de contrato (`provider`). */
  get provider(): ChannelProvider {
    return this.id;
  }

  constructor(private readonly cfg: CloudApiConfig) {}

  verifyInbound(
    req: { headers: Record<string, string>; body: string },
    secrets: CloudApiSecrets,
  ): { ok: true } | { ok: false; code: SignatureFailure } {
    return verifyMetaSignature(req.headers, req.body, secrets.appSecret);
  }

  parseInbound(payload: unknown): CloudApiParseResult {
    return parseWebhook(payload, this.cfg);
  }

  async send(
    msg: OutboundMessageV1,
    ctx: SendContext,
  ): Promise<{ ok: true; value: { providerMessageId: string | null } } | { ok: false; error: SendError }> {
    if (!isSupportedOutbound(msg)) {
      return permanent("PERMANENT", `tipo de contenido no soportado en cloud-api: ${msg.content.type}`);
    }

    let recipient: Recipient | null;
    try {
      recipient = await this.cfg.resolveRecipient(ctx.conversationId);
    } catch {
      return { ok: false, error: { code: "TRANSIENT", message: "no se pudo resolver el destinatario", retryable: true } };
    }
    if (!recipient) return permanent("INVALID_NUMBER", "la conversación no tiene destinatario de WhatsApp");

    let body: unknown;
    if (msg.content.type === "text") {
      const text = msg.content.text;
      if (text.length > this.capabilities.maxTextLength) {
        return permanent("PERMANENT", "texto mayor que el límite del canal");
      }
      if (msg.windowPolicy !== "allow" && !this.windowOpen(recipient.lastInboundAt)) {
        return permanent("WINDOW_CLOSED", "ventana de atención de 24 h cerrada; se requiere plantilla");
      }
      body = buildTextPayload(recipient.waId, text);
    } else if (msg.content.type === "template") {
      const built = buildTemplatePayload(recipient.waId, msg.content, this.cfg.templates ?? {});
      if (!built.ok) return built;
      body = built.body;
    } else {
      return permanent("PERMANENT", "tipo no soportado");
    }

    let token: string;
    try {
      token = await this.cfg.getAccessToken();
    } catch {
      return { ok: false, error: { code: "TRANSIENT", message: "token no disponible en este momento", retryable: true } };
    }

    const base = this.cfg.graphBaseUrl ?? DEFAULT_GRAPH_BASE_URL;
    const url = `${base}/${this.cfg.apiVersion}/${this.cfg.phoneNumberId}/messages`;
    const result = await postMessage({ fetch: this.cfg.fetch, url, token, body });
    return result.ok ? { ok: true, value: { providerMessageId: result.providerMessageId } } : result;
  }

  private windowOpen(lastInboundAt: Date | null): boolean {
    if (!lastInboundAt) return false;
    const now = this.cfg.clock?.now() ?? new Date();
    return now.getTime() - lastInboundAt.getTime() <= WINDOW_MS;
  }
}
