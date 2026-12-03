import { decodePairingCode } from "@/app/canales/pairing-code";
import { consumePairing } from "@/app/canales/pairing";
import { getRuntime, isLiveContainer } from "@/lib/runtime";
import { logger } from "@/lib/log/logger";

/*
 * POST /api/gateway/pair — canje del código de emparejamiento (D1). Lo llama el gateway Baileys al
 * arrancar con GATEWAY_PAIRING_CODE. No usa firma HMAC: el token de un solo uso es la credencial.
 * Respuesta de éxito: id del gateway, organización, canal y secreto compartido (una sola vez).
 * Nunca se registra el código ni el secreto.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "content-type": "application/json", "cache-control": "no-store" } as const;

function reject(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ code, message }), { status, headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reject(400, "BAD_REQUEST", "El cuerpo debe ser JSON.");
  }
  const code = typeof body === "object" && body !== null ? (body as { code?: unknown }).code : undefined;
  const payload = typeof code === "string" ? decodePairingCode(code) : null;
  if (!payload) return reject(400, "PAIRING_INVALID", "El código de emparejamiento no es válido.");

  try {
    const runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return reject(503, "UNAVAILABLE", "Emparejamiento no disponible en este modo.");
    const result = await consumePairing(
      { instance: runtime.container.instance, gateways: runtime.container.gateways, secretsRead: runtime.container.secretsPort },
      payload,
      new Date(),
    );
    if (!result.ok) {
      logger.warn("gateway.pair.rejected", { reason: result.reason, gatewayId: payload.g });
      if (result.reason === "expired") return reject(410, "PAIRING_EXPIRED", "El comando de emparejamiento caducó. Genera uno nuevo en Canales.");
      if (result.reason === "used") return reject(409, "PAIRING_USED", "Este comando ya se usó. Genera uno nuevo en Canales.");
      return reject(401, "PAIRING_INVALID", "El código de emparejamiento no es válido. Genera uno nuevo en Canales.");
    }
    logger.info("gateway.paired", { gatewayId: result.gatewayId });
    return new Response(
      JSON.stringify({
        gatewayId: result.gatewayId,
        organizationId: result.organizationId,
        channelId: result.channelId,
        sharedSecret: result.sharedSecret,
      }),
      { status: 200, headers: NO_STORE },
    );
  } catch {
    logger.error("gateway.pair.failed", {});
    return reject(503, "UNAVAILABLE", "No se pudo completar el emparejamiento. Inténtalo de nuevo.");
  }
}
