import type { TxRepos } from "../application";
import { esNombreReal } from "../identity";
import { ganaNombre, RANGO_FUENTE, type NombreGuardado } from "../pipeline/nombres";

/** Marca de un evento: su instante en ms desde la época. Un instante inválido cuenta como 0 (heredado). */
export function marcaDe(occurredAt: string | Date): number {
  const ms = typeof occurredAt === "string" ? Date.parse(occurredAt) : occurredAt.getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Nombre que trae un mensaje entrante (unidad 2c). El gateway envía el nombre ya resuelto con su rango y su marca (agenda o
 * nombre de chat del mismo contacto, o su pushName). Sin rango ni marca, es su pushName (rango 1) con la marca del mensaje.
 * Null si el texto no es nombre real.
 */
export function nombreDeEntrante(entrante: {
  contactDisplayName: string | null | undefined;
  contactDisplayNameRango?: number | null | undefined;
  contactDisplayNameMarca?: number | null | undefined;
  occurredAt: string | Date;
}): NombreGuardado | null {
  if (!esNombreReal(entrante.contactDisplayName)) return null;
  return {
    texto: (entrante.contactDisplayName ?? "").trim(),
    rango: entrante.contactDisplayNameRango ?? RANGO_FUENTE.pushName,
    marca: entrante.contactDisplayNameMarca ?? marcaDe(entrante.occurredAt),
  };
}

/**
 * Rellena lo que el contacto no tiene: el teléfono si está vacío, y el nombre solo si gana la regla de sustitución
 * (DP2: rango, luego marca, luego texto). Un provisional nunca sustituye a un real, y un nombre heredado sin rango cuenta
 * como 0. No escribe si no cambia nada.
 */
export async function completeContactFromInbound(
  tx: TxRepos,
  organizationId: string,
  contactId: string | null,
  known: { phoneE164: string | null; nombre: NombreGuardado | null },
  now: Date,
): Promise<void> {
  if (!contactId) return;
  const contact = await tx.contacts.findById(contactId, organizationId);
  if (!contact) return;
  let phoneE164 = contact.phoneE164;
  if (phoneE164 === null && known.phoneE164 !== null) {
    // contacts_org_phone_unique: si otro contacto ya tiene ese número, este no lo recibe (la ingesta sigue).
    const holder = await tx.contacts.findByPhoneE164(known.phoneE164, organizationId);
    if (!holder || holder.id === contact.id) phoneE164 = known.phoneE164;
  }
  const actual: NombreGuardado | null = contact.displayName
    ? { texto: contact.displayName, rango: contact.displayNameRango ?? null, marca: contact.displayNameMarca ?? null }
    : null;
  const ganador = known.nombre !== null && ganaNombre(known.nombre, actual) ? known.nombre : null;
  if (phoneE164 === contact.phoneE164 && ganador === null) return;
  await tx.contacts.upsert({
    ...contact,
    phoneE164,
    displayName: ganador ? ganador.texto : contact.displayName,
    displayNameRango: ganador ? ganador.rango : (contact.displayNameRango ?? null),
    displayNameMarca: ganador ? ganador.marca : (contact.displayNameMarca ?? null),
    updatedAt: now,
  });
}
