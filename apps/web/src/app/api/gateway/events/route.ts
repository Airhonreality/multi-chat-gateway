import { z } from "zod";
import { HistoryEventV2 } from "@agency/contracts";
import { historyError } from "@/lib/history/responses";
import { parseBody, withGatewayHistory } from "@/lib/history/gateway-route";
import { logger } from "@/lib/log/logger";

/** Lote máximo de eventos por petición. El gateway trocea por encima de este tamaño. */
export const HISTORY_EVENTS_MAX_BATCH = 100;

const HistoryEventBatch = z.object({
  events: z.array(HistoryEventV2).min(1).max(HISTORY_EVENTS_MAX_BATCH),
});

/**
 * POST /api/gateway/events — lote de eventos de historial (HistoryEventV2, schemaVersion 2).
 * Autenticación HMAC del gateway. Cada evento debe ser de la organización y canal del gateway; si
 * alguno no lo es, se rechaza el lote entero (403). Respuesta por evento: `ok`, `duplicate`, `skipped` (estado
 * de WhatsApp aceptado sin crear nada) o `code`. Tras ingerir, cierra el lote: reordena cada chat que tocó (D97).
 * El tiempo real sigue usando `/api/webhooks/baileys-gateway` (InboundEventV1).
 */
export async function POST(request: Request): Promise<Response> {
  return withGatewayHistory(request, "/api/gateway/events", async ({ ports, organizationId, channelId, body }) => {
    const parsed = parseBody(body, HistoryEventBatch);
    if (parsed instanceof Response) return parsed;

    const outOfScope = parsed.events.some((e) => e.organizationId !== organizationId || e.channelId !== channelId);
    if (outOfScope) return historyError(403, "SCOPE_MISMATCH", "Eventos fuera del alcance del gateway.");

    const results: Array<{ providerMessageId: string; ok: boolean; duplicate?: boolean; skipped?: "estado"; code?: string }> = [];
    // Conversaciones que toca el lote: al cierre se reordenan una vez por chat (etapa g, D97).
    const conversaciones = new Set<string>();
    for (const event of parsed.events) {
      const result = await ports.ingestHistoryEvent({ organizationId, channelId, event });
      if (result.ok && result.conversationId) conversaciones.add(result.conversationId);
      results.push(
        result.ok
          ? { providerMessageId: event.providerMessageId, ok: true, duplicate: result.duplicate, ...(result.skipped ? { skipped: result.skipped } : {}) }
          : { providerMessageId: event.providerMessageId, ok: false, code: result.code },
      );
    }
    // Cierre del lote: el orden cronológico (seq y última hora) se fija aquí, no en cada evento. Un fallo del cierre
    // no cambia la respuesta: los mensajes ya están guardados y cada chat se reintenta en el siguiente lote que lo toque.
    try {
      await ports.cerrarLoteHistorial({ organizationId, conversationIds: [...conversaciones] });
    } catch (error) {
      logger.error("history.batch.close_failed", { organizationId, error: error instanceof Error ? error.name : "unknown" });
    }
    return Response.json({ results }, { headers: { "Cache-Control": "no-store" } });
  });
}
