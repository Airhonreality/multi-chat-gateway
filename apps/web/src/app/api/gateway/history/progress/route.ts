import { HistoryProgress } from "@agency/contracts";
import { parseBody, withGatewayHistory } from "@/lib/history/gateway-route";

/**
 * POST /api/gateway/history/progress — el gateway informa de su progreso (HistoryProgress).
 * Respuesta: `{ control }` con la orden pendiente (`pause` | `resume` | `retry_failed`) o `null`.
 * Autenticación HMAC del gateway.
 */
export async function POST(request: Request): Promise<Response> {
  return withGatewayHistory(request, "/api/gateway/history/progress", async ({ ports, organizationId, channelId, body }) => {
    const parsed = parseBody(body, HistoryProgress);
    if (parsed instanceof Response) return parsed;
    const { pendingControl } = await ports.reportProgress({ organizationId, channelId, progress: parsed });
    return Response.json({ control: pendingControl }, { headers: { "Cache-Control": "no-store" } });
  });
}
