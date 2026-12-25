import { HistoryChatPinsSnapshot, type HistoryChatPinsResponse } from "@agency/contracts";
import { historyError } from "@/lib/history/responses";
import { parseBody, withGatewayHistory } from "@/lib/history/gateway-route";
import { esErrorTransitorio } from "@/lib/history/errores-transitorios";
import { logger } from "@/lib/log/logger";

/**
 * POST /api/gateway/chat-pins: lista COMPLETA de chats fijados del canal, tras una instantánea completa del app state de
 * WhatsApp (R3). Un fijado guardado que no está en la lista se desfija; los demás no se tocan. El gateway solo la envía
 * tras una instantánea completa. Misma autenticación HMAC que los demás gateway. Responde `{ desfijados }`. Un fallo
 * transitorio de base o red responde 503 (D102); el gateway reintenta la resincronización.
 */
export async function POST(request: Request): Promise<Response> {
  return withGatewayHistory(request, "/api/gateway/chat-pins", async ({ ports, organizationId, channelId, body }) => {
    const parsed = parseBody(body, HistoryChatPinsSnapshot);
    if (parsed instanceof Response) return parsed;

    if (parsed.organizationId !== organizationId || parsed.channelId !== channelId) {
      return historyError(403, "SCOPE_MISMATCH", "Fijados fuera del alcance del gateway.");
    }
    if (!(await ports.baseDisponible())) {
      return historyError(503, "HISTORY_UNAVAILABLE", "El historial no está disponible temporalmente.");
    }

    try {
      const r = await ports.reconciliarFijados({ organizationId, channelId, chatJids: parsed.pinnedChatJids });
      if (!r.ok) return historyError(500, "INTERNAL", "No se pudieron reconciliar los fijados.");
      const respuesta: HistoryChatPinsResponse = { desfijados: r.desfijados };
      return Response.json(respuesta, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (esErrorTransitorio(error) || !(await ports.baseDisponible())) throw error;
      logger.error("history.chat_pins.failed", {
        organizationId,
        error: error instanceof Error ? error.name : "unknown",
      });
      return historyError(500, "INTERNAL", "No se pudieron reconciliar los fijados.");
    }
  });
}
