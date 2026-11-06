import { MAX_CONVERSATIONS_PER_TOKEN, UUID_PATTERN } from "@agency/realtime-ably";

/**
 * Ámbito pedido para un token de Ably. Solo puede ser la organización de la sesión y las
 * conversaciones que el llamador indique (cada una se comprueba después contra la base).
 * Función pura: el endpoint la usa antes de tocar el runtime.
 */
export type TokenScope =
  | { ok: true; organizationId: string; conversationIds: string[] }
  | { ok: false; status: 400 | 403; code: string; message: string };

const FOREIGN: TokenScope = {
  ok: false,
  status: 403,
  code: "CHANNEL_FORBIDDEN",
  // Mismo texto para "otra organización" y "no existe": no se revela qué ids existen.
  message: "El canal no pertenece a tu organización",
};

export function tokenScopeFor(params: URLSearchParams, sessionOrganizationId: string): TokenScope {
  const requestedOrg = params.get("organizationId");
  if (requestedOrg !== null && requestedOrg !== sessionOrganizationId) return FOREIGN;

  const requested = [...new Set(params.getAll("conversationId"))];
  if (requested.length > MAX_CONVERSATIONS_PER_TOKEN) {
    return { ok: false, status: 400, code: "TOO_MANY_CONVERSATIONS", message: `Máximo ${MAX_CONVERSATIONS_PER_TOKEN} conversaciones por token` };
  }
  for (const id of requested) {
    if (!UUID_PATTERN.test(id)) {
      return { ok: false, status: 400, code: "BAD_CONVERSATION_ID", message: "conversationId debe ser un UUID" };
    }
  }
  return { ok: true, organizationId: sessionOrganizationId, conversationIds: requested };
}
