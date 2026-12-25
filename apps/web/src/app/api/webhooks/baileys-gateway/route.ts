import { GatewayEnvelope } from "@agency/channel-baileys-client/protocol";
import { conversationKeyOf, JobFailedError, processInboundJob } from "@agency/mock";
import { getRuntime, isLiveContainer } from "@/lib/runtime";
import { authenticateGateway, gatewayAuthErrorResponse } from "@/lib/gateway-auth";
import { logger } from "@/lib/log/logger";
import { esEstadoWhatsapp } from "@/lib/estados-whatsapp";

/**
 * Webhook del gateway Baileys local (docs/03 §7.3, docs/06 §5.3).
 * Recibe eventos de salud (QR, heartbeat, connected, ...) e inbound del gateway.
 * Autenticación por firma HMAC con el secreto compartido `gateway.<id>.shared_secret`.
 * Solo disponible en modo live (el contenedor mock no expone gateways).
 */
export async function POST(request: Request): Promise<Response> {
  let runtime;
  // El cuerpo se lee una sola vez: la firma se verifica sobre él y se reutiliza para el sobre.
  // Leerlo de nuevo lanza "Body already used" y la petición acababa en 400 (el gateway se caía).
  let body: string;
  try {
    runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return new Response(null, { status: 503 });
    body = await request.text();
    await authenticateGateway(
      runtime.container,
      Object.fromEntries(request.headers.entries()),
      "POST",
      "/api/webhooks/baileys-gateway",
      body,
    );
  } catch (error) {
    return gatewayAuthErrorResponse(error);
  }

  const container = runtime.container;
  const parsed = GatewayEnvelope.safeParse(JSON.parse(body));
  if (!parsed.success) {
    logger.warn("gateway.webhook.invalid_envelope", { issues: parsed.error.issues });
    return new Response(null, { status: 400 });
  }

  const envelope = parsed.data;

  if (envelope.kind === "health") {
    const { health } = envelope;
    const gatewayId = Object.fromEntries(request.headers.entries())["x-gateway-id"]!;
    const row = await container.gateways.findById(gatewayId);
    if (!row) return new Response(null, { status: 401 });

    const now = new Date();
    await container.gateways.recordHealth(
      row.organizationId,
      row.channelId!,
      gatewayId,
      health.type as Extract<Parameters<typeof container.gateways.recordHealth>[3], string>,
      health.detail,
      now,
    );
    // El latido también debe fijar lastHeartbeatAt y el estado en línea: sin eso la página nunca pasa a "Listo".
    if (health.type === "heartbeat") {
      const detail = health.detail as { connected?: unknown; version?: unknown };
      await container.gateways.recordHeartbeat(
        gatewayId,
        { version: typeof detail.version === "string" ? detail.version : null, connected: detail.connected === true },
        now,
      );
    }
    return new Response(null, { status: 200 });
  }

  // kind === "inbound"
  const event = envelope.event;
  const gatewayId = Object.fromEntries(request.headers.entries())["x-gateway-id"]!;
  const row = await container.gateways.findById(gatewayId);
  if (!row) return new Response(null, { status: 401 });
  if (event.organizationId !== row.organizationId || event.channelId !== row.channelId) {
    logger.warn("gateway.webhook.scope_mismatch", { gatewayId, eventOrg: event.organizationId, gatewayOrg: row.organizationId });
    return new Response(null, { status: 403 });
  }
  // Un estado de WhatsApp no es una conversación: se acepta (200) sin crear conversación ni mensaje.
  if (esEstadoWhatsapp(event.externalContactId)) {
    logger.info("gateway.webhook.status_skipped", { gatewayId });
    return new Response(null, { status: 200 });
  }

  // Mismo sumidero que la nube (processInboundJob, packages/mock): ingesta idempotente, aviso realtime después del
  // commit (message.created o message.reordered) y ai.run.requested. Sin él, la interfaz no se entera de los mensajes de Baileys.
  try {
    await processInboundJob(container, { conversationKey: conversationKeyOf(event), event });
  } catch (error) {
    if (!(error instanceof JobFailedError)) throw error;
    logger.error("gateway.webhook.ingest_failed", { gatewayId, error: error.useCaseError.code });
    return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 200 });
}
