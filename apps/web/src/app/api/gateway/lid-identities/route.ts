import { HistoryLidIdentitiesResponse, HistoryLidIdentitiesSnapshot } from "@agency/contracts";
import { historyError } from "@/lib/history/responses";
import { parseBody, withGatewayHistory } from "@/lib/history/gateway-route";
import { esErrorTransitorio } from "@/lib/history/errores-transitorios";
import { logger } from "@/lib/log/logger";

/**
 * POST /api/gateway/lid-identities: pares teléfono ↔ @lid que el almacén de Baileys conoce para chats con número (sesión 3).
 * El núcleo guarda el @lid como identidad del contacto de la conversación de ese número en el canal; sin conversación no
 * crea nada, y repetir la lista no duplica identidades. Misma autenticación HMAC que los demás gateway. Responde
 * `{ aplicados }`. Un fallo transitorio de base o red responde 503 (D102); el gateway lo reintentará en la próxima
 * resincronización.
 */
export async function POST(request: Request): Promise<Response> {
  return withGatewayHistory(request, "/api/gateway/lid-identities", async ({ ports, organizationId, channelId, body }) => {
    const parsed = parseBody(body, HistoryLidIdentitiesSnapshot);
    if (parsed instanceof Response) return parsed;

    if (parsed.organizationId !== organizationId || parsed.channelId !== channelId) {
      return historyError(403, "SCOPE_MISMATCH", "Identidades fuera del alcance del gateway.");
    }
    if (!(await ports.baseDisponible())) {
      return historyError(503, "HISTORY_UNAVAILABLE", "El historial no está disponible temporalmente.");
    }

    try {
      const r = await ports.registrarIdentidadesLid({ organizationId, channelId, mapeos: parsed.mapeos });
      if (!r.ok) return historyError(500, "INTERNAL", "No se pudieron registrar las identidades LID.");
      const respuesta = HistoryLidIdentitiesResponse.parse({ aplicados: r.aplicados });
      return Response.json(respuesta, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (esErrorTransitorio(error) || !(await ports.baseDisponible())) throw error;
      logger.error("history.lid_identities.failed", {
        organizationId,
        error: error instanceof Error ? error.name : "unknown",
      });
      return historyError(500, "INTERNAL", "No se pudieron registrar las identidades LID.");
    }
  });
}
