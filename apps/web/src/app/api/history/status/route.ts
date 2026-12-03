import { UUID } from "@agency/contracts";
import { withSessionHistory } from "@/lib/history/session-route";
import { historyError } from "@/lib/history/responses";

/**
 * GET /api/history/status[?channelId=<uuid>] — progreso agregado de la importación para la UI
 * (HistoryProgress). Sin `channelId`, agrega todos los canales de la organización de la sesión.
 * Requiere `inbox:read`.
 */
export async function GET(request: Request): Promise<Response> {
  return withSessionHistory(request, "inbox:read", async ({ session, ports }) => {
    const channelParam = new URL(request.url).searchParams.get("channelId");
    if (channelParam !== null && !UUID.safeParse(channelParam).success) {
      return historyError(400, "BAD_REQUEST", "channelId debe ser un UUID");
    }
    const progress = await ports.progress({ organizationId: session.organizationId, channelId: channelParam });
    return Response.json(progress, { headers: { "Cache-Control": "no-store" } });
  });
}
