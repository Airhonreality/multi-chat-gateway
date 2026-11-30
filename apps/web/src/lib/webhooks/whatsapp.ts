import {
  handleWebhookPost,
  handleWebhookVerification,
  type CloudApiConfig,
  type CloudApiSecrets,
  type WebhookSink,
} from "@agency/channel-cloud-api";
import { applyDeliveryStatus, type SecretsPort } from "@agency/core";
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
 * Webhook de WhatsApp Cloud API (docs/03, 2; docs/decisions/e7-cloud-api.md; docs/decisions/e13-cierre-ui.md).
 * La verificación de firma, la suscripción y el parseo viven en `@agency/channel-cloud-api`; aquí
 * solo se conectan con el puerto de persistencia del contenedor. La ruta se autentica por firma
 * (X-Hub-Signature-256) y no por sesión: es la excepción documentada en E7.
 *
 * Los secretos y el canal salen de la configuración de la instancia (tabla `secrets` y `channels`,
 * gestionadas en /canales), nunca del entorno. Si falta algo, la ruta responde 503 con un mensaje
 * que indica dónde configurarlo.
 */

/** Nombres lógicos de los secretos que usa el webhook (docs/06, sección 2.2). */
export const WHATSAPP_SECRET_NAMES = {
  appSecret: "channel.cloud_api.app_secret",
  verifyToken: "channel.cloud_api.verify_token",
} as const;

/**
 * Tiempo de vida de la caché de secretos del webhook, por proceso. Un secreto rotado tarda como mucho
 * este tiempo en aplicarse; los eventos que lleguen antes se verifican con el valor anterior.
 */
export const WHATSAPP_SECRETS_CACHE_TTL_MS = 30_000;

/** Límite de tamaño del cuerpo (docs/03, 2, paso 1). */
export const MAX_WEBHOOK_BYTES = 1_048_576;

/** Canal cloud-api que usa el webhook: id interno, organización y phone_number_id de Meta. */
export interface WhatsappChannelRef {
  id: string;
  organizationId: string;
  externalAccountId: string;
}

/** Falta configuración de WhatsApp (canal o credenciales). El mensaje es apto para la respuesta HTTP. */
export class WhatsappNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WhatsappNotConfiguredError";
  }
}

/**
 * Canal de mock: el fixture `cloud-api` (su `externalAccountId` es el phone_number_id de Meta). Sirve de
 * valor por defecto en las pruebas en proceso; la ruta resuelve el canal con `whatsappAccess`.
 */
export function whatsappChannelOf(channels: readonly ChannelFixture[] = CHANNELS): ChannelFixture {
  const channel = channels.find((c) => c.provider === "cloud-api");
  if (!channel) throw new Error("No hay canal cloud-api configurado");
  return channel;
}

function fixtureChannelRef(): WhatsappChannelRef {
  const fixture = whatsappChannelOf();
  return { id: fixture.id, organizationId: fixture.organizationId, externalAccountId: fixture.externalAccountId };
}

/**
 * Canal cloud-api de la instancia. En live, el propietario fija la organización y el canal es la fila
 * de `channels` con provider cloud-api (creada en /canales). En mock, el fixture.
 */
export async function resolveWhatsappChannel(container: AppContainer): Promise<WhatsappChannelRef> {
  if (!("instance" in container)) return fixtureChannelRef();
  const owner = await container.instance.ownerContext();
  if (!owner) throw new WhatsappNotConfiguredError("WhatsApp no configurado: la instancia aún no tiene propietario (completa /setup).");
  const row = (await container.instance.channelsOf(owner.organizationId)).find(
    (c) => c.provider === "cloud-api" && c.status !== "disabled",
  );
  if (!row) throw new WhatsappNotConfiguredError("WhatsApp no configurado: no hay canal de WhatsApp Cloud API. Créalo en /canales.");
  return { id: row.id, organizationId: row.organizationId, externalAccountId: row.externalAccountId };
}

/** Caché corta por proceso, separada por puerto de secretos (cada contenedor tiene la suya). */
const SECRET_CACHE = new WeakMap<SecretsPort, Map<string, { value: string; expiresAt: number }>>();

/** Solo estos mensajes significan "no existe": cualquier otro error (base caída) se propaga. */
function isMissingSecretError(error: unknown): boolean {
  return error instanceof Error && /^Secreto no (configurado|encontrado)/.test(error.message);
}

async function readSecretCached(port: SecretsPort, organizationId: string, name: string): Promise<string | null> {
  let cache = SECRET_CACHE.get(port);
  if (!cache) {
    cache = new Map();
    SECRET_CACHE.set(port, cache);
  }
  const key = `${organizationId}:${name}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) return hit.value;
  try {
    const value = await port.get({ organizationId, name });
    if (value.length === 0) return null;
    cache.set(key, { value, expiresAt: now + WHATSAPP_SECRETS_CACHE_TTL_MS });
    return value;
  } catch (error) {
    if (isMissingSecretError(error)) return null;
    throw error;
  }
}

/**
 * App Secret y verify token desde el puerto de secretos (tabla `secrets`, descifrados). Si falta alguno,
 * lanza WhatsappNotConfiguredError con los que faltan. Nunca lee el entorno.
 */
export async function resolveWhatsappSecrets(port: SecretsPort, organizationId: string): Promise<CloudApiSecrets> {
  const [appSecret, verifyToken] = await Promise.all([
    readSecretCached(port, organizationId, WHATSAPP_SECRET_NAMES.appSecret),
    readSecretCached(port, organizationId, WHATSAPP_SECRET_NAMES.verifyToken),
  ]);
  const missing: string[] = [];
  if (appSecret === null) missing.push("App Secret");
  if (verifyToken === null) missing.push("verify token");
  if (appSecret === null || verifyToken === null) {
    throw new WhatsappNotConfiguredError(
      `WhatsApp no configurado: faltan ${missing.join(" y ")} en /canales.`,
    );
  }
  return { appSecret, verifyToken };
}

export type WhatsappAccess =
  | { ok: true; channel: WhatsappChannelRef; secrets: CloudApiSecrets }
  | { ok: false; message: string };

/**
 * Canal y secretos para atender una petición del webhook. `ok: false` con un mensaje claro si la
 * instancia no tiene el canal o sus credenciales. Los errores de infraestructura se lanzan (la ruta
 * responde 503 genérico).
 */
export async function whatsappAccess(container: AppContainer): Promise<WhatsappAccess> {
  try {
    const channel = await resolveWhatsappChannel(container);
    const secrets = await resolveWhatsappSecrets(container.secretsPort, channel.organizationId);
    return { ok: true, channel, secrets };
  } catch (error) {
    if (error instanceof WhatsappNotConfiguredError) return { ok: false, message: error.message };
    throw error;
  }
}

/**
 * Configuración del canal para el webhook. El envío no pasa por aquí: `getAccessToken` falla si se usa.
 */
function webhookConfigOf(channel: WhatsappChannelRef): CloudApiConfig {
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
function sinkFor(container: AppContainer, channel: WhatsappChannelRef): WebhookSink {
  // El pipeline de IA lo ejecuta el JobPort en proceso del contenedor (ver ensureMockJobs).
  ensureMockJobs(container);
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
 * Ningún cuerpo de respuesta contiene detalles internos. `secrets` y `channel` los resuelve la ruta
 * (`whatsappAccess`); por defecto, el canal del fixture (pruebas en proceso).
 */
export async function whatsappReceive(
  request: Request,
  container: AppContainer,
  secrets: CloudApiSecrets,
  channel: WhatsappChannelRef = fixtureChannelRef(),
): Promise<Response> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES) return new Response(null, { status: 413 });

  const rawBody = new Uint8Array(await request.arrayBuffer());
  if (rawBody.byteLength > MAX_WEBHOOK_BYTES) return new Response(null, { status: 413 });

  const headers: Record<string, string | undefined> = {};
  request.headers.forEach((value, key) => {
    headers[key] = value;
  });

  const result = await handleWebhookPost(
    { headers, rawBody },
    webhookConfigOf(channel),
    secrets,
    sinkFor(container, channel),
  );
  return new Response(null, { status: result.status });
}
