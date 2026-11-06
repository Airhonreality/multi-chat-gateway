import { safeEqualStrings } from "./signature";

export interface SubscriptionResult {
  status: 200 | 403;
  /** Con 200, el challenge tal cual, como text/plain. */
  body?: string;
}

/**
 * Verificación de suscripción del webhook (GET de Meta):
 * hub.mode=subscribe, hub.verify_token igual al configurado, y devolver hub.challenge.
 */
export function verifySubscription(
  query: Record<string, string | undefined>,
  verifyToken: string,
): SubscriptionResult {
  const mode = query["hub.mode"];
  const token = query["hub.verify_token"];
  const challenge = query["hub.challenge"];
  if (!verifyToken || mode !== "subscribe" || token === undefined || challenge === undefined) {
    return { status: 403 };
  }
  if (!safeEqualStrings(token, verifyToken)) return { status: 403 };
  return { status: 200, body: challenge };
}
