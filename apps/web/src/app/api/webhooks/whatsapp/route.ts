import { getRuntime } from "@/lib/runtime";
import { whatsappReceive, whatsappSecretsFromEnv, whatsappVerify } from "@/lib/webhooks/whatsapp";

/**
 * Webhook de WhatsApp Cloud API. Autenticación por firma, no por sesión (excepción documentada en
 * docs/decisions/e7-cloud-api.md). GET: suscripción de Meta. POST: eventos con persistencia síncrona.
 */

/** GET: verificación de suscripción (hub.mode, hub.verify_token, hub.challenge). */
export function GET(request: Request): Response {
  return whatsappVerify(new URL(request.url), whatsappSecretsFromEnv(process.env));
}

/** POST: si el runtime no puede persistir (p. ej. live sin adaptadores), responde 503 y Meta reintenta. */
export async function POST(request: Request): Promise<Response> {
  let container;
  try {
    ({ container } = await getRuntime());
  } catch {
    return new Response(null, { status: 503 });
  }
  return whatsappReceive(request, container, whatsappSecretsFromEnv(process.env));
}
