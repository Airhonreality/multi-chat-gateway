import { GatewayAckBody } from "@agency/channel-baileys-client/protocol";
import { getRuntime, isLiveContainer } from "@/lib/runtime";
import { authenticateGateway, gatewayAuthErrorResponse } from "@/lib/gateway-auth";
import { logger } from "@/lib/log/logger";

/**
 * POST /api/gateway/acks — el gateway acusa recibo de un comando de envío.
 * Autenticación por firma HMAC. Solo aplica si el comando pertenece al gateway y está `delivered`.
 * Solo disponible en modo live.
 */
export async function POST(request: Request): Promise<Response> {
  let runtime;
  try {
    runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return new Response(null, { status: 503 });
    const headers = Object.fromEntries(request.headers.entries());
    const body = await request.text();
    const { container, gatewayId } = await authenticateGateway(runtime.container, headers, "POST", "/api/gateway/acks", body);

    const parsed = GatewayAckBody.safeParse(JSON.parse(body));
    if (!parsed.success) {
      logger.warn("gateway.acks.invalid_body", { gatewayId, issues: parsed.error.issues });
      return new Response(null, { status: 400 });
    }

    const { id, result } = parsed.data;
    const ok = await container.gatewayCommands.ack(gatewayId, id, result, new Date());
    if (!ok) return new Response(null, { status: 409 });
    return new Response(null, { status: 200 });
  } catch (error) {
    return gatewayAuthErrorResponse(error);
  }
}
