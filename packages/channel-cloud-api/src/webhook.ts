import { verifyMetaSignature } from "./signature";
import { verifySubscription, type SubscriptionResult } from "./subscription";
import { parseWebhook } from "./parse";
import type { CloudApiConfig, CloudApiSecrets, WebhookSink } from "./types";

export interface WebhookRequest {
  headers: Record<string, string | undefined>;
  /** Cuerpo exacto recibido (bytes UTF-8). No re-serializar JSON: la firma se calcula sobre estos bytes. */
  rawBody: string | Uint8Array;
}

export interface WebhookResponse {
  status: 200 | 400 | 401 | 503;
  /** Motivo técnico o de recuento; nunca contiene secretos ni el cuerpo. */
  reason?: string;
  duplicates?: number;
}

/** Verificación de suscripción (GET). Expone solo el challenge en caso de éxito. */
export function handleWebhookVerification(
  query: Record<string, string | undefined>,
  secrets: CloudApiSecrets,
): SubscriptionResult {
  return verifySubscription(query, secrets.verifyToken);
}

/**
 * Procesa un POST de webhook de forma síncrona con la persistencia:
 * 1. Verifica X-Hub-Signature-256 sobre el cuerpo crudo; sin firma válida no toca nada (401).
 * 2. Parsea el cuerpo; un envelope inválido firmado devuelve 400.
 * 3. Persiste cada evento y estado. Si el sink lanza, responde 503 sin confirmar:
 *    Meta reintenta. Los eventos ya persistidos quedan y el reintento no los duplica.
 * 4. Solo con todo persistido responde 200.
 */
export async function handleWebhookPost(
  req: WebhookRequest,
  cfg: CloudApiConfig,
  secrets: CloudApiSecrets,
  sink: WebhookSink,
): Promise<WebhookResponse> {
  const sig = verifyMetaSignature(req.headers, req.rawBody, secrets.appSecret);
  if (!sig.ok) return { status: 401, reason: sig.code };

  let payload: unknown;
  try {
    const text = typeof req.rawBody === "string" ? req.rawBody : new TextDecoder().decode(req.rawBody);
    payload = JSON.parse(text);
  } catch {
    return { status: 400, reason: "JSON_INVALID" };
  }

  const parsed = parseWebhook(payload, cfg);
  if (!parsed.ok) return { status: 400, reason: "ENVELOPE_INVALID" };

  let duplicates = 0;
  try {
    for (const event of parsed.events) {
      const { inserted } = await sink.saveInbound(event);
      if (!inserted) duplicates += 1;
    }
    for (const update of parsed.statuses) {
      await sink.applyStatus(update);
    }
  } catch {
    // Sin detalles del error en la respuesta: el motivo va a logs con redacción, no a Meta.
    return { status: 503, reason: "PERSISTENCE_UNAVAILABLE" };
  }

  return { status: 200, duplicates };
}
