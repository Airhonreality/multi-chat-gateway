import { GatewayCommandsResponse } from "@agency/channel-baileys-client/protocol";
import { getRuntime, isLiveContainer } from "@/lib/runtime";
import { authenticateGateway, gatewayAuthErrorResponse } from "@/lib/gateway-auth";

/**
 * GET /api/gateway/commands — el gateway reclama comandos de envío pendientes.
 * Autenticación por firma HMAC. Devuelve hasta `limit` comandos `queued` del gateway.
 * Solo disponible en modo live.
 */
export async function GET(request: Request): Promise<Response> {
  let runtime;
  let gatewayId: string;
  let container: Awaited<ReturnType<typeof authenticateGateway>>["container"];
  try {
    runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return new Response(null, { status: 503 });
    const headers = Object.fromEntries(request.headers.entries());
    const result = await authenticateGateway(runtime.container, headers, "GET", "/api/gateway/commands", "");
    gatewayId = result.gatewayId;
    container = result.container;
  } catch (error) {
    return gatewayAuthErrorResponse(error);
  }

  const limitParam = new URL(request.url).searchParams.get("limit");
  const limit = limitParam ? Math.min(parseInt(limitParam, 10) || 10, 100) : 10;

  const commands = await container.gatewayCommands.claim(gatewayId, limit, new Date());
  const body: GatewayCommandsResponse = {
    commands: commands.map((c) => ({
      id: c.id,
      jid: c.jid,
      text: c.text ?? "",
      createdAt: c.createdAt.toISOString(),
    })),
  };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}
