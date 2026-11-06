/**
 * Aislamiento por organización (E12, hallazgo C). Comprueba que un recurso pertenece a la
 * organización de la sesión. Si no pertenece, o no existe en esa organización, la respuesta es
 * la misma: así no se revela qué identificadores existen en otras organizaciones.
 */
export interface OrgScopedLookup {
  findById(id: string, organizationId: string): Promise<unknown>;
}

export async function conversationInOrganization(
  conversations: OrgScopedLookup,
  conversationId: string,
  organizationId: string,
): Promise<boolean> {
  const found = await conversations.findById(conversationId, organizationId);
  return found !== null && found !== undefined;
}
