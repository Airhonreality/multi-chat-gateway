import { verifyGatewayRequest, type GatewayVerifyFailure } from "@agency/channel-baileys-client/protocol";
import type { AppContainer, LiveRuntime } from "@/lib/runtime";
import { isLiveContainer } from "@/lib/runtime";
import { logger } from "@/lib/log/logger";

/** Nombres lógicos de los secretos compartidos de cada gateway (docs/06, sección 2.2). */
export function gatewaySecretName(gatewayId: string): string {
  return `gateway.${gatewayId}.shared_secret`;
}

/** Autentica una petición del gateway local Baileys (firma HMAC + anti-replay).
 * Devuelve el contenedor live y el id del gateway, o lanza con un código de fallo legible. */
export async function authenticateGateway(
  container: AppContainer,
  headers: Record<string, string | undefined>,
  method: string,
  path: string,
  body: string | Uint8Array,
): Promise<GatewayAuthContext> {
  if (!isLiveContainer(container)) {
    throw new GatewayAuthError("GATEWAY_NOT_FOUND");
  }

  const gatewayIdHeader = Object.entries(headers).find(([k]) => k.toLowerCase() === "x-gateway-id");
  const gatewayId = gatewayIdHeader ? gatewayIdHeader[1] : undefined;
  if (!gatewayId) throw new GatewayAuthError("MISSING_HEADERS");

  const row = await container.gateways.findById(gatewayId);
  if (!row) throw new GatewayAuthError("GATEWAY_NOT_FOUND");

  let sharedSecret: string;
  try {
    sharedSecret = await container.secretsPort.get({ organizationId: row.organizationId, name: gatewaySecretName(gatewayId) });
  } catch {
    throw new GatewayAuthError("SECRET_NOT_CONFIGURED");
  }

  const now = Date.now();
  const result = verifyGatewayRequest({ headers, method, path, body, secret: sharedSecret, now });
  if (!result.ok) {
    logger.warn("gateway.auth_failed", { gatewayId, code: result.code });
    throw new GatewayAuthError(result.code);
  }
  return { container, gatewayId, organizationId: row.organizationId, channelId: row.channelId };
}

/** Contexto de una petición autenticada del gateway: contenedor live y alcance (organización y canal). */
export interface GatewayAuthContext {
  container: LiveRuntime["container"];
  gatewayId: string;
  organizationId: string;
  /** null si el gateway aún no está vinculado a un canal. */
  channelId: string | null;
}

export class GatewayAuthError extends Error {
  readonly code: GatewayVerifyFailure | "GATEWAY_NOT_FOUND" | "SECRET_NOT_CONFIGURED";
  constructor(code: GatewayVerifyFailure | "GATEWAY_NOT_FOUND" | "SECRET_NOT_CONFIGURED") {
    super(`gateway auth: ${code}`);
    this.name = "GatewayAuthError";
    this.code = code;
  }
}

export function gatewayAuthErrorResponse(error: unknown): Response {
  if (error instanceof GatewayAuthError) {
    return new Response(null, { status: 401 });
  }
  return new Response(null, { status: 503 });
}
