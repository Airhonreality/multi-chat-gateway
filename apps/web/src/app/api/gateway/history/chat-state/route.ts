import { HistoryChatStateRequest, type HistoryChatStateResponse } from "@agency/contracts";
import { authenticateGateway, gatewayAuthErrorResponse, type GatewayAuthContext } from "@/lib/gateway-auth";
import { getRuntime, isLiveContainer } from "@/lib/runtime";
import { historyError } from "@/lib/history/responses";
import { logger } from "@/lib/log/logger";

const PATH = "/api/gateway/history/chat-state";

/**
 * POST /api/gateway/history/chat-state — el gateway informa del estado de importación de un chat
 * (HistoryChatStateRequest). Respuesta: `{ updated }`; false si el chat aún no tiene conversación.
 * Autenticación HMAC del gateway. Usa el repositorio directamente (`historyRepo`): el puerto
 * `HistoryPorts` aún no expone esta operación.
 */
export async function POST(request: Request): Promise<Response> {
  let auth: GatewayAuthContext;
  let bodyText: string;
  try {
    const runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return new Response(null, { status: 503 });
    bodyText = await request.text();
    auth = await authenticateGateway(runtime.container, Object.fromEntries(request.headers.entries()), request.method, PATH, bodyText);
  } catch (error) {
    return gatewayAuthErrorResponse(error);
  }

  if (!auth.channelId) return historyError(409, "GATEWAY_NOT_LINKED", "El gateway no está vinculado a un canal.");

  let json: unknown;
  try {
    json = JSON.parse(bodyText);
  } catch {
    return historyError(400, "BAD_REQUEST", "El cuerpo debe ser JSON");
  }
  const parsed = HistoryChatStateRequest.safeParse(json);
  if (!parsed.success) {
    return historyError(400, "BAD_REQUEST", parsed.error.issues.map((i) => i.message).join("; "));
  }

  try {
    const updated = await auth.container.historyRepo.setHistoryStateByChatJid(
      auth.organizationId,
      auth.channelId,
      parsed.data.chatJid,
      parsed.data.state,
    );
    const response: HistoryChatStateResponse = { updated };
    return Response.json(response, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logger.error("history.gateway.chat_state_failed", {
      gatewayId: auth.gatewayId,
      error: error instanceof Error ? error.name : "unknown",
    });
    return historyError(503, "HISTORY_UNAVAILABLE", "El historial no está disponible temporalmente.");
  }
}
