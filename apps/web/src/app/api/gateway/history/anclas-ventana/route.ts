import { HistoryWindowAnchorsResponse } from "@agency/contracts";
import { z } from "zod";
import { withGatewayHistoryGet } from "@/lib/history/gateway-route";
import { historyError } from "@/lib/history/responses";

const PATH = "/api/gateway/history/anclas-ventana";

const Desde = z.string().datetime();

/**
 * GET /api/gateway/history/anclas-ventana?desde=<ISO> — ancla superior de cada chat del canal para una recuperación de
 * ventana (disparador manual del gateway): por conversación, el mensaje más antiguo con id de WhatsApp y hora igual o
 * posterior a `desde`. Las conversaciones sin mensajes desde `desde` no aparecen. Solo lectura.
 * Respuesta: `HistoryWindowAnchorsResponse` (`{ anclas }`), sin caché. Autenticación HMAC del gateway, sin cuerpo.
 * La firma cubre la ruta sin query string (igual que el resto de rutas GET del gateway).
 */
export async function GET(request: Request): Promise<Response> {
  return withGatewayHistoryGet(request, PATH, async ({ ports, organizationId, channelId }) => {
    const desdeTexto = new URL(request.url).searchParams.get("desde");
    const desde = desdeTexto === null ? null : Desde.safeParse(desdeTexto);
    if (desde === null || !desde.success) {
      return historyError(400, "PARAMETRO_INVALIDO", "El parámetro desde debe ser una fecha ISO 8601.");
    }
    const anclas = await ports.listWindowAnchors({ organizationId, channelId, desde: new Date(desde.data) });
    // Valida la forma antes de responder: un fallo aquí se registra y responde 503 (no se envía una respuesta mal formada).
    const response: HistoryWindowAnchorsResponse = HistoryWindowAnchorsResponse.parse({ anclas });
    return Response.json(response, { headers: { "Cache-Control": "no-store" } });
  });
}
