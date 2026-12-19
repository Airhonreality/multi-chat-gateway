import { solicitarCodigoDispositivo } from "@/app/canales/pairing";
import { getRuntime, isLiveContainer } from "@/lib/runtime";
import { logger } from "@/lib/log/logger";

/*
 * POST /api/gateway/device-codes — el gateway pide un código de dispositivo (ADR-017). No lleva credenciales:
 * la respuesta es el código en claro, una única vez, para que el gateway lo muestre en su salida. La web
 * guarda solo su hash. Nunca se registra el código.
 *
 * Respuesta 200: { code: "ABCD-EFGH", expiresAt: ISO }.
 * Errores: 429 DEVICE_CODE_FULL (demasiados pendientes), 503 UNAVAILABLE (sin propietario o sin base live).
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "content-type": "application/json", "cache-control": "no-store" } as const;

function reject(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ code, message }), { status, headers: NO_STORE });
}

export async function POST(): Promise<Response> {
  try {
    const runtime = await getRuntime();
    if (!isLiveContainer(runtime.container)) return reject(503, "UNAVAILABLE", "Alta por código no disponible en este modo.");
    const result = await solicitarCodigoDispositivo(
      { instance: runtime.container.instance, deviceCodes: runtime.container.deviceCodes },
      { now: new Date() },
    );
    if (!result.ok) {
      if (result.reason === "full") {
        return reject(429, "DEVICE_CODE_FULL", "Hay demasiadas solicitudes pendientes. Espera unos minutos y vuelve a intentarlo.");
      }
      return reject(503, "UNAVAILABLE", "La instalación aún no tiene propietario: termina la configuración inicial.");
    }
    logger.info("gateway.device_code.requested", {});
    return new Response(JSON.stringify({ code: result.code, expiresAt: result.expiresAt }), { status: 200, headers: NO_STORE });
  } catch {
    logger.error("gateway.device_code.failed", {});
    return reject(503, "UNAVAILABLE", "No se pudo generar el código. Inténtalo de nuevo.");
  }
}
