import { z } from "zod";
import { authenticateGateway, gatewayAuthErrorResponse, type GatewayAuthContext } from "@/lib/gateway-auth";
import { getRuntime, isLiveContainer } from "@/lib/runtime";
import { logger } from "@/lib/log/logger";
import { historyPortsOf, type HistoryPorts } from "./ports";
import { HISTORY_NOT_WIRED, historyError } from "./responses";

export interface GatewayHistoryContext {
  ports: HistoryPorts;
  organizationId: string;
  channelId: string;
  body: unknown;
}

/**
 * Envoltorio común de las rutas `/api/gateway/*` de historial: autentica con la firma HMAC del
 * gateway (mismo mecanismo que el resto), exige un canal vinculado, parsea el cuerpo JSON y entrega
 * los puertos ya acotados a la organización y canal del gateway.
 */
export async function withGatewayHistory(
  request: Request,
  path: string,
  handler: (ctx: GatewayHistoryContext) => Promise<Response>,
): Promise<Response> {
  let auth: GatewayAuthContext;
  let bodyText: string;
  try {
    const runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return new Response(null, { status: 503 });
    bodyText = await request.text();
    auth = await authenticateGateway(runtime.container, Object.fromEntries(request.headers.entries()), request.method, path, bodyText);
  } catch (error) {
    return gatewayAuthErrorResponse(error);
  }

  if (!auth.channelId) return historyError(409, "GATEWAY_NOT_LINKED", "El gateway no está vinculado a un canal.");
  const ports = historyPortsOf(auth.container);
  if (!ports) return HISTORY_NOT_WIRED();

  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return historyError(400, "BAD_REQUEST", "El cuerpo debe ser JSON");
  }

  try {
    return await handler({ ports, organizationId: auth.organizationId, channelId: auth.channelId, body });
  } catch (error) {
    // Nombre y mensaje del error, sin pila. La causa del ORM solo con HISTORY_ERROR_DETAIL=1: puede llevar fragmentos de datos.
    const cause = error instanceof Error && (error as { cause?: unknown }).cause instanceof Error ? ((error as { cause?: Error }).cause as Error).message : "";
    const detail = process.env.HISTORY_ERROR_DETAIL === "1" ? `causa: ${cause.slice(0, 300)}` : undefined;
    logger.error("history.gateway.failed", {
      path,
      gatewayId: auth.gatewayId,
      error: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message.slice(0, 200) : undefined,
      detail,
    });
    return historyError(503, "HISTORY_UNAVAILABLE", "El historial no está disponible temporalmente.");
  }
}

/** Valida el cuerpo con un esquema Zod. Devuelve el dato o una respuesta 400 (instancia de Response). */
export function parseBody<T extends z.ZodType>(body: unknown, schema: T): z.infer<T> | Response {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return historyError(400, "BAD_REQUEST", parsed.error.issues.map((i) => i.message).join("; "));
  }
  return parsed.data;
}
