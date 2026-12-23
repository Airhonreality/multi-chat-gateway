import {
  HistoryChatStateBatchRequest,
  HistoryChatStateBatchResponse,
  HistoryChatStateRequest,
  type HistoryChatStateResponse,
} from "@agency/contracts";
import { authenticateGateway, gatewayAuthErrorResponse, type GatewayAuthContext } from "@/lib/gateway-auth";
import { getRuntime, isLiveContainer } from "@/lib/runtime";
import { historyError, HISTORY_NOT_WIRED } from "@/lib/history/responses";
import { historyPortsOf } from "@/lib/history/ports";
import { logger } from "@/lib/log/logger";

const PATH = "/api/gateway/history/chat-state";

/**
 * POST /api/gateway/history/chat-state — el gateway informa del estado de importación de los chats.
 *
 * Dos formas, por el campo que traiga el cuerpo:
 *  - Un chat (`{ chatJid, state }`, gateway anterior). Respuesta: `{ updated }`; si es false, `motivo: "sin_conversacion"`.
 *  - Lote (`{ chats: [{ chatJid, state }, ...] }`, hasta HISTORY_CHAT_STATE_BATCH_MAX). Respuesta: `{ results }`, un
 *    resultado por chat, en el mismo orden, con `updated` y `motivo` cuando el chat no tiene conversación.
 * El chat no tiene conversación en el canal si nunca llegó un mensaje suyo: no es un error. Un @lid se resuelve por su
 * alias, como en la ingesta. Un lote se aplica en una sola transacción. Autenticación HMAC del gateway. Escribe por el
 * puerto `HistoryPorts.setChatStates`, para que la huella del cableado cubra la operación (ver wiring.ts).
 */
export async function POST(request: Request): Promise<Response> {
  let auth: GatewayAuthContext;
  let bodyText: string;
  try {
    const runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return new Response(null, { status: 503 });
    bodyText = await request.text();
    auth = await authenticateGateway(runtime.container, Object.fromEntries(request.headers.entries()), request.method, PATH, bodyText);
  } catch (error) {
    return gatewayAuthErrorResponse(error);
  }

  if (!auth.channelId) return historyError(409, "GATEWAY_NOT_LINKED", "El gateway no está vinculado a un canal.");
  const ports = historyPortsOf(auth.container);
  if (!ports) return HISTORY_NOT_WIRED();

  let json: unknown;
  try {
    json = JSON.parse(bodyText);
  } catch {
    return historyError(400, "BAD_REQUEST", "El cuerpo debe ser JSON");
  }
  const esLote = json !== null && typeof json === "object" && "chats" in json;
  if (esLote) {
    const lote = HistoryChatStateBatchRequest.safeParse(json);
    if (!lote.success) return historyError(400, "BAD_REQUEST", lote.error.issues.map((i) => i.message).join("; "));
    try {
      const resultados = await ports.setChatStates({ organizationId: auth.organizationId, channelId: auth.channelId, states: lote.data.chats });
      const sinConversacion = resultados.filter((r) => !r.updated).length;
      if (sinConversacion > 0) {
        // Un chat sin conversación no es error: queda contado, sin un aviso por chat.
        logger.warn("history.gateway.chat_state_sin_conversacion", { gatewayId: auth.gatewayId, chats: sinConversacion });
      }
      const response: HistoryChatStateBatchResponse = {
        results: resultados.map((r) => (r.updated ? { chatJid: r.chatJid, updated: true } : { chatJid: r.chatJid, updated: false, motivo: "sin_conversacion" })),
      };
      return Response.json(response, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return fallaEstado(error, auth.gatewayId);
    }
  }

  const parsed = HistoryChatStateRequest.safeParse(json);
  if (!parsed.success) {
    return historyError(400, "BAD_REQUEST", parsed.error.issues.map((i) => i.message).join("; "));
  }

  try {
    const [resultado] = await ports.setChatStates({
      organizationId: auth.organizationId,
      channelId: auth.channelId,
      states: [{ chatJid: parsed.data.chatJid, state: parsed.data.state }],
    });
    const updated = resultado?.updated ?? false;
    if (!updated) {
      // El núcleo no puede aplicar el estado sin conversación: queda con causa, no en silencio.
      logger.warn("history.gateway.chat_state_sin_conversacion", { gatewayId: auth.gatewayId });
    }
    const response: HistoryChatStateResponse = updated ? { updated } : { updated, motivo: "sin_conversacion" };
    return Response.json(response, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return fallaEstado(error, auth.gatewayId);
  }
}

/** Fallo de la base al aplicar el estado: 503 para que el gateway lo reintente (el estado es idempotente). */
function fallaEstado(error: unknown, gatewayId: string): Response {
  logger.error("history.gateway.chat_state_failed", {
    gatewayId,
    error: error instanceof Error ? error.name : "unknown",
  });
  return historyError(503, "HISTORY_UNAVAILABLE", "El historial no está disponible temporalmente.");
}
