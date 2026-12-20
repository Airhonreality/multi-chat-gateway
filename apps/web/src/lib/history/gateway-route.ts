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

/** Alcance de una petición del gateway ya autenticada: sin cuerpo (GET). */
export interface GatewayHistoryScope {
  ports: HistoryPorts;
  organizationId: string;
  channelId: string;
}

/** Contexto común tras autenticar: alcance, id del gateway (para el registro) y el texto crudo del cuerpo. */
interface GatewayScopeResuelto extends GatewayHistoryScope {
  gatewayId: string;
  bodyText: string;
}

/**
 * Parte común de las rutas `/api/gateway/*` de historial: autentica con la firma HMAC del gateway (mismo mecanismo
 * que el resto), exige un canal vinculado y resuelve los puertos. `conCuerpo` decide si se lee el cuerpo (POST) que
 * entra en la firma; en GET el cuerpo es vacío. Devuelve la respuesta de error o el alcance resuelto.
 */
async function resolverAlcanceGateway(
  request: Request,
  path: string,
  conCuerpo: boolean,
): Promise<GatewayScopeResuelto | Response> {
  let auth: GatewayAuthContext;
  let bodyText = "";
  try {
    const runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return new Response(null, { status: 503 });
    if (conCuerpo) bodyText = await request.text();
    auth = await authenticateGateway(runtime.container, Object.fromEntries(request.headers.entries()), request.method, path, bodyText);
  } catch (error) {
    return gatewayAuthErrorResponse(error);
  }

  if (!auth.channelId) return historyError(409, "GATEWAY_NOT_LINKED", "El gateway no está vinculado a un canal.");
  const ports = historyPortsOf(auth.container);
  if (!ports) return HISTORY_NOT_WIRED();

  return { ports, organizationId: auth.organizationId, channelId: auth.channelId, gatewayId: auth.gatewayId, bodyText };
}

/** Ejecuta el manejador de la ruta. Un fallo de infraestructura se registra sin pila y responde 503. */
async function ejecutarManejador(path: string, gatewayId: string, manejador: () => Promise<Response>): Promise<Response> {
  try {
    return await manejador();
  } catch (error) {
    // Nombre y mensaje del error, sin pila. La causa del ORM solo con HISTORY_ERROR_DETAIL=1: puede llevar fragmentos de datos.
    const cause = error instanceof Error && (error as { cause?: unknown }).cause instanceof Error ? ((error as { cause?: Error }).cause as Error).message : "";
    const detail = process.env.HISTORY_ERROR_DETAIL === "1" ? `causa: ${cause.slice(0, 300)}` : undefined;
    logger.error("history.gateway.failed", {
      path,
      gatewayId,
      error: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message.slice(0, 200) : undefined,
      detail,
    });
    return historyError(503, "HISTORY_UNAVAILABLE", "El historial no está disponible temporalmente.");
  }
}

/**
 * Envoltorio de las rutas POST `/api/gateway/*` de historial: autenticación, alcance, cuerpo JSON y manejador.
 * El cuerpo se parsea tras la autenticación; un cuerpo que no es JSON responde 400.
 */
export async function withGatewayHistory(
  request: Request,
  path: string,
  handler: (ctx: GatewayHistoryContext) => Promise<Response>,
): Promise<Response> {
  const alcance = await resolverAlcanceGateway(request, path, true);
  if (alcance instanceof Response) return alcance;

  let body: unknown;
  try {
    body = JSON.parse(alcance.bodyText);
  } catch {
    return historyError(400, "BAD_REQUEST", "El cuerpo debe ser JSON");
  }

  return ejecutarManejador(path, alcance.gatewayId, () =>
    handler({ ports: alcance.ports, organizationId: alcance.organizationId, channelId: alcance.channelId, body }),
  );
}

/**
 * Envoltorio de las rutas GET `/api/gateway/*` de historial: misma autenticación HMAC y mismo alcance que
 * `withGatewayHistory`, sin cuerpo (la firma se calcula con cuerpo vacío).
 */
export async function withGatewayHistoryGet(
  request: Request,
  path: string,
  handler: (ctx: GatewayHistoryScope) => Promise<Response>,
): Promise<Response> {
  const alcance = await resolverAlcanceGateway(request, path, false);
  if (alcance instanceof Response) return alcance;

  return ejecutarManejador(path, alcance.gatewayId, () =>
    handler({ ports: alcance.ports, organizationId: alcance.organizationId, channelId: alcance.channelId }),
  );
}

/** Valida el cuerpo con un esquema Zod. Devuelve el dato o una respuesta 400 (instancia de Response). */
export function parseBody<T extends z.ZodType>(body: unknown, schema: T): z.infer<T> | Response {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return historyError(400, "BAD_REQUEST", parsed.error.issues.map((i) => i.message).join("; "));
  }
  return parsed.data;
}
