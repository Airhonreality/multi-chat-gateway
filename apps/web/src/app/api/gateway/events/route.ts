import { z } from "zod";
import { HistoryEventV2 } from "@agency/contracts";
import { historyError } from "@/lib/history/responses";
import { parseBody, withGatewayHistory } from "@/lib/history/gateway-route";
import { esErrorTransitorio } from "@/lib/history/errores-transitorios";
import type { HistoryIngestResult } from "@/lib/history/ports";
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
 * de WhatsApp, o aviso de sistema de un chat sin conversación, H1, aceptado sin crear nada) o `code`. Tras ingerir, cierra el lote: reordena cada chat que tocó (D97).
 * Fallos (D102): antes de ingerir se comprueba que la base está abierta; si no lo está, el lote responde 503. Un evento
 * con fallo no transitorio queda `ok: false` con `code: "INTERNAL"` y no afecta al resto; un fallo transitorio de base
 * o red responde 503 para el lote (ver errores-transitorios.ts). Límite conocido: un evento que no cumple el esquema
 * rechaza el lote entero (400); se mide en F4.
 * El tiempo real sigue usando `/api/webhooks/baileys-gateway` (InboundEventV1).
 */
export async function POST(request: Request): Promise<Response> {
  return withGatewayHistory(request, "/api/gateway/events", async ({ ports, organizationId, channelId, body }) => {
    const parsed = parseBody(body, HistoryEventBatch);
    if (parsed instanceof Response) return parsed;

    const outOfScope = parsed.events.some((e) => e.organizationId !== organizationId || e.channelId !== channelId);
    if (outOfScope) return historyError(403, "SCOPE_MISMATCH", "Eventos fuera del alcance del gateway.");

    // Antes de ingerir: si la base está cerrada (apagado) o caída, el lote entero espera con 503 (D102). Sin esta
    // comprobación, cada evento fallaría con un error sin código y quedaría como INTERNAL, que el gateway cuenta como
    // fallo del mensaje.
    if (!(await ports.baseDisponible())) {
      return historyError(503, "HISTORY_UNAVAILABLE", "El historial no está disponible temporalmente.");
    }

    const results: Array<{
      providerMessageId: string;
      ok: boolean;
      duplicate?: boolean;
      skipped?: "estado" | "aviso_sin_conversacion";
      code?: string;
    }> = [];
    // Conversaciones que toca el lote: al cierre se reordenan una vez por chat (etapa g, D97).
    const conversaciones = new Set<string>();
    for (const event of parsed.events) {
      let result: HistoryIngestResult;
      try {
        result = await ports.ingestHistoryEvent({ organizationId, channelId, event });
      } catch (error) {
        // Fallo transitorio, o base que ya no está abierta (apagado a mitad de lote): el lote entero responde 503 y el
        // gateway lo reintenta sin gastar intento. Un error sin código no se reconoce por su texto: se comprueba la base.
        if (esErrorTransitorio(error) || !(await ports.baseDisponible())) throw error;
        // Fallo determinista de este evento (D102): solo él queda rechazado. El resto del lote se ingiere y se cierra.
        logger.error("history.event.failed", {
          providerMessageId: event.providerMessageId,
          error: error instanceof Error ? error.name : "unknown",
        });
        results.push({ providerMessageId: event.providerMessageId, ok: false, code: "INTERNAL" });
        continue;
      }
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
