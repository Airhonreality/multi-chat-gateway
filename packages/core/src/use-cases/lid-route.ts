import type { TxRepos } from "../application";
import { phoneJidOfE164, phoneJidOfLid } from "../identity";

/**
 * JID de número con el que se enruta un chat @lid. Primero el alias que trae el evento (número del
 * proveedor). Si el evento no lo trae (el gateway no lo resolvió al publicar), se usa el alias ya
 * guardado en contact_identities: si su contacto tiene teléfono, el chat cae en la conversación de ese
 * número. Sin alias válido, null y el @lid se enruta por sí mismo.
 */
export async function routedPhoneJidOfLid(
  tx: TxRepos,
  input: { organizationId: string; channelId: string; externalId: string; alternate: string | null | undefined },
): Promise<string | null> {
  const fromEvent = phoneJidOfLid(input.externalId, input.alternate);
  if (fromEvent || !input.externalId.endsWith("@lid")) return fromEvent;
  const identities = tx.contactIdentities;
  if (!identities?.findContactIdByExternalId) return null;
  const contactId = await identities.findContactIdByExternalId({
    organizationId: input.organizationId,
    channelId: input.channelId,
    externalId: input.externalId,
  });
  if (!contactId) return null;
  const contact = await tx.contacts.findById(contactId, input.organizationId);
  return phoneJidOfE164(contact?.phoneE164);
}
