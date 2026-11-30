import { GatewayEnvelope } from "@agency/channel-baileys-client/protocol";
import { ingestInbound } from "@agency/core";
import { getRuntime, isLiveContainer } from "@/lib/runtime";
import { authenticateGateway, gatewayAuthErrorResponse } from "@/lib/gateway-auth";
import { logger } from "@/lib/log/logger";

/**
 * Webhook del gateway Baileys local (docs/03 §7.3, docs/06 §5.3).
 * Recibe eventos de salud (QR, heartbeat, connected, ...) e inbound del gateway.
 * Autenticación por firma HMAC con el secreto compartido `gateway.<id>.shared_secret`.
 * Solo disponible en modo live (el contenedor mock no expone gateways).
 */
export async function POST(request: Request): Promise<Response> {
  let runtime;
  try {
    runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return new Response(null, { status: 503 });
    const body = await request.text();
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
  let body: string;
  try {
    body = await request.text();
  } catch {
    return new Response(null, { status: 400 });
  }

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

    await container.gateways.recordHealth(
      row.organizationId,
      row.channelId!,
      gatewayId,
      health.type as Extract<Parameters<typeof container.gateways.recordHealth>[3], string>,
      health.detail,
      new Date(),
    );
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

  const result = await ingestInbound(
    { event, organizationId: row.organizationId, channelId: row.channelId!, signatureVerified: true },
    {
      conversations: container.conversations,
      messages: container.messages,
      inboundEvents: container.inboundEvents,
      contacts: container.contacts,
      jobs: container.jobs,
      clock: container.clock,
      ids: container.ids,
      uow: container.uow,
    },
  );
  if (!result.ok) {
    logger.error("gateway.webhook.ingest_failed", { gatewayId, error: result.error.code });
    return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 200 });
}
