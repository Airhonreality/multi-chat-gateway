import { getRuntime } from "@/lib/runtime";
import { whatsappAccess, whatsappReceive, whatsappVerify, type WhatsappAccess } from "@/lib/webhooks/whatsapp";
import { logger } from "@/lib/log/logger";

/**
 * Webhook de WhatsApp Cloud API. Autenticación por firma, no por sesión (excepción documentada en
 * docs/decisions/e7-cloud-api.md). GET: suscripción de Meta. POST: eventos con persistencia síncrona.
 * Canal y secretos salen de la configuración de la instancia (/canales), no del entorno.
 */

const TEXT = { "content-type": "text/plain; charset=utf-8" } as const;

/** Sin canal o credenciales: 503 con el motivo (no contiene valores de secretos). */
function notConfigured(access: Extract<WhatsappAccess, { ok: false }>): Response {
  return new Response(access.message, { status: 503, headers: TEXT });
}

/** Error de infraestructura (base, descifrado): 503 genérico; el detalle va a logs redactados. */
function unavailable(error: unknown): Response {
  logger.error("webhook.whatsapp.config_unavailable", { message: error instanceof Error ? error.message : String(error) });
  return new Response("Servicio no disponible", { status: 503, headers: TEXT });
}

/** GET: verificación de suscripción (hub.mode, hub.verify_token, hub.challenge). */
export async function GET(request: Request): Promise<Response> {
  let access: WhatsappAccess;
  try {
    const { container } = await getRuntime();
    access = await whatsappAccess(container);
  } catch (error) {
    return unavailable(error);
  }
  if (!access.ok) return notConfigured(access);
  return whatsappVerify(new URL(request.url), access.secrets);
}

/** POST: si el runtime no puede persistir o falta configuración, responde 503 y Meta reintenta. */
export async function POST(request: Request): Promise<Response> {
  let runtime;
  let access: WhatsappAccess;
  try {
    runtime = await getRuntime();
    access = await whatsappAccess(runtime.container);
  } catch (error) {
    return unavailable(error);
  }
  if (!access.ok) return notConfigured(access);
  return whatsappReceive(request, runtime.container, access.secrets, access.channel);
}
