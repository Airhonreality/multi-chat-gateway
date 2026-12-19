import { HistoryControlCommand, UUID } from "@agency/contracts";
import { withSessionHistory } from "@/lib/history/session-route";
import { historyError } from "@/lib/history/responses";

/**
 * POST /api/history/control — pausar, reanudar o reintentar elementos fallidos de la importación.
 * Body: `{ action: "pause" | "resume" | "retry_failed" }`, y opcionalmente `channelId` (query).
 * Requiere `admin:manage` (mismo permiso que /canales). La orden la aplica el gateway al recogerla
 * en su siguiente `POST /api/gateway/history/progress`.
 */
export async function POST(request: Request): Promise<Response> {
  return withSessionHistory(request, "admin:manage", async ({ session, ports }) => {
    const channelParam = new URL(request.url).searchParams.get("channelId");
    if (channelParam === null) return historyError(400, "BAD_REQUEST", "channelId es obligatorio");
    if (!UUID.safeParse(channelParam).success) return historyError(400, "BAD_REQUEST", "channelId debe ser un UUID");

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return historyError(400, "BAD_REQUEST", "El cuerpo debe ser JSON");
    }
    const parsed = HistoryControlCommand.safeParse(raw);
    if (!parsed.success) return historyError(400, "BAD_REQUEST", "action debe ser pause, resume o retry_failed");

    const { pendiente, ...progress } = await ports.control({
      organizationId: session.organizationId,
      channelId: channelParam,
      command: parsed.data,
    });
    // 202 cuando la orden queda pendiente de que el gateway vuelva a conectarse.
    return Response.json(
      { ...progress, pendiente },
      { status: pendiente ? 202 : 200, headers: { "Cache-Control": "no-store" } },
    );
  });
}
