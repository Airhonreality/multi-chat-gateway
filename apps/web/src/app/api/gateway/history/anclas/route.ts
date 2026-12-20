import { HistoryAnchorsResponse } from "@agency/contracts";
import { withGatewayHistoryGet } from "@/lib/history/gateway-route";

const PATH = "/api/gateway/history/anclas";

/**
 * GET /api/gateway/history/anclas — ancla inferior de cada chat del canal (D115): el último mensaje con id de
 * WhatsApp de cada conversación. El gateway la usa para resincronizar tras un apagón. Solo lectura.
 * Respuesta: `HistoryAnchorsResponse` (`{ anclas }`), sin caché. Autenticación HMAC del gateway, sin cuerpo.
 */
export async function GET(request: Request): Promise<Response> {
  return withGatewayHistoryGet(request, PATH, async ({ ports, organizationId, channelId }) => {
    const anclas = await ports.listLastAnchors({ organizationId, channelId });
    // Valida la forma antes de responder: un fallo aquí se registra y responde 503 (no se envía una respuesta mal formada).
    const response: HistoryAnchorsResponse = HistoryAnchorsResponse.parse({ anclas });
    return Response.json(response, { headers: { "Cache-Control": "no-store" } });
  });
}
