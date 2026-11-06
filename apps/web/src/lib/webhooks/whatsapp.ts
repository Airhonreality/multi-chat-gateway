import {
  handleWebhookPost,
  handleWebhookVerification,
  type CloudApiConfig,
  type CloudApiSecrets,
  type WebhookSink,
} from "@agency/channel-cloud-api";
import { applyDeliveryStatus } from "@agency/core";
import {
  CHANNELS,
  conversationChannel,
  conversationKeyOf,
  processInboundJob,
  type ChannelFixture,
} from "@agency/mock";
import { ensureMockJobs } from "@/lib/inngest/mock-jobs";
import type { AppContainer } from "@/lib/runtime";
import { logger } from "@/lib/log/logger";

/**
 * Webhook de WhatsApp Cloud API (docs/03, 2; docs/decisions/e7-cloud-api.md).
 * La verificación de firma, la suscripción y el parseo viven en `@agency/channel-cloud-api`; aquí
 * solo se conectan con el puerto de persistencia del contenedor. La ruta se autentica por firma
 * (X-Hub-Signature-256) y no por sesión: es la excepción documentada en E7.
 */

export const WHATSAPP_APP_SECRET_ENV = "WHATSAPP_APP_SECRET";
export const WHATSAPP_VERIFY_TOKEN_ENV = "WHATSAPP_VERIFY_TOKEN";

/** Límite de tamaño del cuerpo (docs/03, 2, paso 1). */
export const MAX_WEBHOOK_BYTES = 1_048_576;

/**
 * Secretos desde el entorno. Sin variable, el valor queda vacío y el webhook falla cerrado:
 * POST responde 401 y GET responde 403. Nunca se escriben valores en el repositorio.
 */
export function whatsappSecretsFromEnv(env: Record<string, string | undefined>): CloudApiSecrets {
  return {
    appSecret: env[WHATSAPP_APP_SECRET_ENV] ?? "",
    verifyToken: env[WHATSAPP_VERIFY_TOKEN_ENV] ?? "",
  };
}

/**
 * Configuración del canal para el webhook. En mock, el canal es el fixture `cloud-api` y su
 * `externalAccountId` es el phone_number_id de Meta. El envío no pasa por esta configuración:
 * las dependencias de envío lanzan si se usan aquí.
 */
export function whatsappChannelOf(channels: readonly ChannelFixture[] = CHANNELS): ChannelFixture {
  const channel = channels.find((c) => c.provider === "cloud-api");
  if (!channel) throw new Error("No hay canal cloud-api configurado");
  return channel;
}

function webhookConfigOf(channel: ChannelFixture): CloudApiConfig {
  const noSend = (): Promise<never> => Promise.reject(new Error("El webhook no envía mensajes"));
  return {
    organizationId: channel.organizationId,
    channelId: channel.id,
    phoneNumberId: channel.externalAccountId,
    apiVersion: "no-usada-en-webhook",
    fetch: noSend,
    getAccessToken: noSend,
    resolveRecipient: async () => null,
  };
}

/**
 * Sink de persistencia. Mensajes entrantes: `processInboundJob` (ingesta idempotente por id de Meta,
 * realtime después del commit y `ai.run.requested` si la IA está activa). Estados: `applyDeliveryStatus`
 * busca el mensaje saliente por su id de proveedor y aplica la transición válida (docs/03, 7.2).
 * Si la persistencia lanza, el handler responde 503 y Meta reintenta.
 */
function sinkFor(container: AppContainer): WebhookSink {
  // El pipeline de IA lo ejecuta el JobPort en proceso del contenedor mock (ver ensureMockJobs).
  ensureMockJobs(container);
  const channel = whatsappChannelOf();
  return {
    async saveInbound(event) {
      const result = await processInboundJob(container, { conversationKey: conversationKeyOf(event), event });
      return { inserted: !result.isDuplicate };
    },
    async applyStatus(update) {
      const result = await applyDeliveryStatus(
        {
          organizationId: channel.organizationId,
          providerMessageId: update.providerMessageId,
          status: update.status,
          occurredAt: new Date(update.occurredAt),
          errorCode: update.errorCode ?? null,
        },
        { uow: container.uow },
      );
      if (!result.ok) throw new Error(result.error.message);
      const out = result.value;
      if (out.outcome === "pending") {
        // Llegó antes de que el relay guardara el wamid: el recibo queda guardado y el relay lo aplica
        // al guardar el id (drainPendingReceipts). No es un fallo del webhook: se responde 200.
        logger.info("recibo pendiente del relay", { status: update.status });
        return;
      }
      if (out.outcome === "unknown_message") {
        // Compatibilidad con la unión del puerto: el caso de uso actual no lo produce.
        logger.warn("estado de entrega sin mensaje local", { status: update.status });
        return;
      }
      if (out.outcome === "applied" && out.conversationId !== null && out.messageId !== null) {
        await container.realtime.publish(conversationChannel(out.conversationId), {
          v: 1,
          type: "message.status",
          organizationId: channel.organizationId,
          conversationId: out.conversationId,
          correlationId: container.ids.next(),
          emittedAt: container.clock.now().toISOString(),
          payload: { messageId: out.messageId, status: out.status },
        });
      }
    },
  };
}

/** GET de suscripción de Meta: devuelve hub.challenge solo con el modo y el verify token correctos. */
export function whatsappVerify(url: URL, secrets: CloudApiSecrets): Response {
  const query: Record<string, string | undefined> = {};
  for (const [key, value] of url.searchParams.entries()) query[key] = value;
  const result = handleWebhookVerification(query, secrets);
  if (result.status !== 200 || result.body === undefined) return new Response(null, { status: 403 });
  return new Response(result.body, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
}

/**
 * POST de eventos: límite de tamaño, verificación de firma sobre los bytes exactos, parseo y
 * persistencia síncrona. Respuestas: 200 (todo persistido), 400, 401 (firma), 413, 503 (persistencia).
 * Ningún cuerpo de respuesta contiene detalles internos.
 */
export async function whatsappReceive(
  request: Request,
  container: AppContainer,
  secrets: CloudApiSecrets,
): Promise<Response> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES) return new Response(null, { status: 413 });

  const rawBody = new Uint8Array(await request.arrayBuffer());
  if (rawBody.byteLength > MAX_WEBHOOK_BYTES) return new Response(null, { status: 413 });

  const headers: Record<string, string | undefined> = {};
  request.headers.forEach((value, key) => {
    headers[key] = value;
  });

  const channel = whatsappChannelOf();
  const result = await handleWebhookPost(
    { headers, rawBody },
    webhookConfigOf(channel),
    secrets,
    sinkFor(container),
  );
  return new Response(null, { status: result.status });
}
