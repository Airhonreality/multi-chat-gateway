import { HistoryVerifyRequest, type HistoryVerifyResponse } from "@agency/contracts";
import { parseBody, withGatewayHistory } from "@/lib/history/gateway-route";

/**
 * POST /api/gateway/history/verify — comprobación de solo lectura para la reconciliación cola ↔ base.
 * Por chat: existencia de la conversación, número de mensajes y presencia de sus dos anclas.
 * No modifica la base. Autenticación HMAC del gateway.
 */
export async function POST(request: Request): Promise<Response> {
  return withGatewayHistory(request, "/api/gateway/history/verify", async ({ ports, organizationId, channelId, body }) => {
    const parsed = parseBody(body, HistoryVerifyRequest);
    if (parsed instanceof Response) return parsed;
    const results = await ports.verifyChats({ organizationId, channelId, chats: parsed.chats });
    const response: HistoryVerifyResponse = { results };
    return Response.json(response, { headers: { "Cache-Control": "no-store" } });
  });
}
