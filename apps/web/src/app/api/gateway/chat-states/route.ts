import { HistoryChatStateBatch, type HistoryChatState } from "@agency/contracts";
import { historyError } from "@/lib/history/responses";
import { parseBody, withGatewayHistory } from "@/lib/history/gateway-route";
import { esErrorTransitorio } from "@/lib/history/errores-transitorios";
import { logger } from "@/lib/log/logger";

type ResultadoEstado = { chatJid: string; ok: boolean; aplicado?: boolean; code?: string };

/**
 * POST /api/gateway/chat-states: lote de estados de chat de WhatsApp (H5: fijado, archivado y última actividad). Es la
 * ruta hermana de /api/gateway/events y usa la misma autenticación HMAC del gateway. Cada estado debe ser de la
 * organización y el canal del gateway; si alguno no lo es, se rechaza el lote entero (403). Respuesta por estado: `ok`
 * con `aplicado` (false si el chat aún no tiene conversación: no es error) o `code`. Un fallo transitorio de base o red
 * responde 503 para el lote, como en los eventos (D102); un fallo determinista de un estado no afecta al resto.
 */
export async function POST(request: Request): Promise<Response> {
  return withGatewayHistory(request, "/api/gateway/chat-states", async ({ ports, organizationId, channelId, body }) => {
    const parsed = parseBody(body, HistoryChatStateBatch);
    if (parsed instanceof Response) return parsed;

    const outOfScope = parsed.states.some((s: HistoryChatState) => s.organizationId !== organizationId || s.channelId !== channelId);
    if (outOfScope) return historyError(403, "SCOPE_MISMATCH", "Estados fuera del alcance del gateway.");

    if (!(await ports.baseDisponible())) {
      return historyError(503, "HISTORY_UNAVAILABLE", "El historial no está disponible temporalmente.");
    }

    const results: ResultadoEstado[] = [];
    for (const state of parsed.states) {
      try {
        const r = await ports.registrarEstadoChat({ organizationId, channelId, state });
        results.push(
          r.ok
            ? { chatJid: state.chatJid, ok: true, aplicado: r.aplicado }
            : { chatJid: state.chatJid, ok: false, code: r.code },
        );
      } catch (error) {
        if (esErrorTransitorio(error) || !(await ports.baseDisponible())) throw error;
        logger.error("history.chat_state.failed", {
          organizationId,
          error: error instanceof Error ? error.name : "unknown",
        });
        results.push({ chatJid: state.chatJid, ok: false, code: "INTERNAL" });
      }
    }
    return Response.json({ results }, { headers: { "Cache-Control": "no-store" } });
  });
}
