/**
 * Nombres de canal y capacidades de Ably (docs/03-mensajeria.md §6.1). Funciones puras: el
 * adaptador y el endpoint de token las usan para que ambos hablen de los mismos canales.
 */

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Máximo de conversaciones por token: limita el tamaño de la capacidad. */
export const MAX_CONVERSATIONS_PER_TOKEN = 50;

export function orgInboxChannel(organizationId: string): string {
  return `org:${organizationId}:inbox`;
}

export function conversationChannel(conversationId: string): string {
  return `conv:${conversationId}`;
}

/**
 * Capacidad (JSON) de un token de cliente: solo `subscribe` sobre el inbox de la organización y
 * sobre las conversaciones pedidas. Nunca `publish` ni `presence`: solo el servidor publica.
 * Los ids deben ser UUID y pertenecer a la organización; esa comprobación la hace el llamador
 * (la base de datos) y aquí se valida el formato para no construir capacidades con texto libre.
 */
export function buildCapability(input: { organizationId: string; conversationIds: readonly string[] }): string {
  assertUuid(input.organizationId, "organizationId");
  if (input.conversationIds.length > MAX_CONVERSATIONS_PER_TOKEN) {
    throw new Error(`demasiadas conversaciones (máximo ${MAX_CONVERSATIONS_PER_TOKEN})`);
  }
  const capability: Record<string, string[]> = { [orgInboxChannel(input.organizationId)]: ["subscribe"] };
  for (const id of input.conversationIds) {
    assertUuid(id, "conversationId");
    capability[conversationChannel(id)] = ["subscribe"];
  }
  return JSON.stringify(capability);
}

/** Lista de canales que cubre una capacidad construida con `buildCapability`. */
export function capabilityChannels(input: { organizationId: string; conversationIds: readonly string[] }): string[] {
  return [orgInboxChannel(input.organizationId), ...input.conversationIds.map(conversationChannel)];
}

function assertUuid(value: string, field: string): void {
  if (!UUID_PATTERN.test(value)) throw new Error(`${field} no es un UUID`);
}
