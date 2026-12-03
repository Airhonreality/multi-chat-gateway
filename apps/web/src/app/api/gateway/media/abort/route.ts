import { MediaUploadAbort } from "@agency/contracts";
import { historyError } from "@/lib/history/responses";
import { mediaKeyBelongsTo } from "@/lib/history/media-keys";
import { parseBody, withGatewayHistory } from "@/lib/history/gateway-route";

/**
 * POST /api/gateway/media/abort — el gateway cancela una subida multipart abierta (fallo a mitad).
 * Autenticación HMAC del gateway. La clave debe pertenecer a la organización del gateway.
 */
export async function POST(request: Request): Promise<Response> {
  return withGatewayHistory(request, "/api/gateway/media/abort", async ({ ports, organizationId, channelId, body }) => {
    const parsed = parseBody(body, MediaUploadAbort);
    if (parsed instanceof Response) return parsed;
    if (!mediaKeyBelongsTo(parsed.objectKey, organizationId)) {
      return historyError(403, "FORBIDDEN", "La clave no pertenece a la organización del gateway.");
    }
    await ports.abortMediaUpload({ organizationId, channelId, request: parsed });
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  });
}
