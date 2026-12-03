import { MediaUploadPlanRequest } from "@agency/contracts";
import { parseBody, withGatewayHistory } from "@/lib/history/gateway-route";

/**
 * POST /api/gateway/media/plan — el gateway pide plan de subida para un medio (docs/08 §13.1).
 * Autenticación HMAC del gateway. Sin `alreadyStored`, la respuesta trae URLs firmadas (`direct`) o
 * `mode: "local"` (adaptador fs). Requiere los puertos de historial (501 si no están cableados).
 */
export async function POST(request: Request): Promise<Response> {
  return withGatewayHistory(request, "/api/gateway/media/plan", async ({ ports, organizationId, channelId, body }) => {
    const parsed = parseBody(body, MediaUploadPlanRequest);
    if (parsed instanceof Response) return parsed;
    const plan = await ports.planMediaUpload({ organizationId, channelId, request: parsed });
    return Response.json(plan, { headers: { "Cache-Control": "no-store" } });
  });
}
