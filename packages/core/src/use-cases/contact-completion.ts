import type { TxRepos } from "../application";
import { esNombreProvisional } from "../identity";

/**
 * Rellena lo que el contacto no tiene: el teléfono si está vacío y el nombre solo si es provisional
 * (un nombre elegido a mano no se pisa). No escribe si no cambia nada.
 */
export async function completeContactFromInbound(
  tx: TxRepos,
  organizationId: string,
  contactId: string | null,
  known: { phoneE164: string | null; displayName: string | null },
  now: Date,
): Promise<void> {
  if (!contactId) return;
  const contact = await tx.contacts.findById(contactId, organizationId);
  if (!contact) return;
  const phoneE164 = contact.phoneE164 ?? known.phoneE164;
  const incomingName = known.displayName?.trim() ?? "";
  const displayName =
    esNombreProvisional(contact.displayName) && incomingName !== "" && !esNombreProvisional(incomingName)
      ? incomingName
      : contact.displayName;
  if (phoneE164 === contact.phoneE164 && displayName === contact.displayName) return;
  await tx.contacts.upsert({ ...contact, phoneE164, displayName, updatedAt: now });
}
