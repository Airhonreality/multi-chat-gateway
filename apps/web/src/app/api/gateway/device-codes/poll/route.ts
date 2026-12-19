import { sondearCodigoDispositivo } from "@/app/canales/pairing";
import { getRuntime, isLiveContainer } from "@/lib/runtime";
import { logger } from "@/lib/log/logger";

/*
 * POST /api/gateway/device-codes/poll — el gateway sondea el estado de su código (ADR-017). Body: { code }.
 * La credencial solo viaja aquí y solo una vez: cuando el código está aprobado, la respuesta "approved"
 * incluye el secreto compartido y el código queda como recogido ("used" en sondeos posteriores).
 *
 * Respuestas 200 con { status }:
 *   pending   { expiresAt }                     aún sin aprobar
 *   expired                                     caducó sin aprobarse: el gateway pide otro
 *   approved  { gatewayId, organizationId, channelId, sharedSecret }   (una sola vez)
 *   used                                        ya se recogió
 *   retry                                       aprobado pero la credencial aún no está lista: sondear de nuevo
 *   404 { status: "not_found" }                 código desconocido o mal formado
 * Nunca se registra el código ni el secreto.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "content-type": "application/json", "cache-control": "no-store" } as const;

function reject(status: number, body: object): Response {
  return new Response(JSON.stringify(body), { status, headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reject(400, { status: "bad_request", message: "El cuerpo debe ser JSON." });
  }
  const code = typeof body === "object" && body !== null ? (body as { code?: unknown }).code : undefined;
  if (typeof code !== "string") return reject(400, { status: "bad_request", message: "Falta el código." });

  try {
    const runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return reject(503, { status: "unavailable" });
    const estado = await sondearCodigoDispositivo(
      {
        instance: runtime.container.instance,
        deviceCodes: runtime.container.deviceCodes,
        secretsRead: runtime.container.secretsPort,
      },
      { code, now: new Date() },
    );
    if (estado.status === "not_found") return reject(404, { status: "not_found" });
    if (estado.status === "approved") logger.info("gateway.device_code.picked_up", { gatewayId: estado.gatewayId });
    return reject(200, estado);
  } catch {
    logger.error("gateway.device_code.poll_failed", {});
    return reject(503, { status: "unavailable" });
  }
}
