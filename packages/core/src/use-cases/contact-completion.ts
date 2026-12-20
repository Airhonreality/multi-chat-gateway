import type { InboundParticipantV1 } from "@agency/contracts";
import type { TxRepos } from "../application";
import { esNombreReal, phoneE164OfJid } from "../identity";
import { ganaNombre, RANGO_FUENTE, type NombreGuardado } from "../pipeline/nombres";

/** Marca de un evento: su instante en ms desde la época. Un instante inválido cuenta como 0 (heredado). */
export function marcaDe(occurredAt: string | Date): number {
  const ms = typeof occurredAt === "string" ? Date.parse(occurredAt) : occurredAt.getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Nombre en vivo (texto, rango y marca) con los valores por omisión de la etapa: sin rango, el pushName (rango 1); sin marca,
 * la del evento. Null si el texto no es nombre real. Lo usan el contacto del mensaje y el de su participante (unidad 2f).
 */
function nombreEnVivo(
  texto: string | null | undefined,
  rango: number | null | undefined,
  marca: number | null | undefined,
  occurredAt: string | Date,
): NombreGuardado | null {
  if (!esNombreReal(texto)) return null;
  return {
    texto: (texto ?? "").trim(),
    rango: rango ?? RANGO_FUENTE.pushName,
    marca: marca ?? marcaDe(occurredAt),
  };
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
  return nombreEnVivo(entrante.contactDisplayName, entrante.contactDisplayNameRango, entrante.contactDisplayNameMarca, entrante.occurredAt);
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

/**
 * Contacto que ya es del participante (unidad 2f): el de su mismo teléfono, o el del @lid que ya guardó como alias. Null si no
 * hay ninguno; el llamador decide si lo crea.
 */
async function contactoDelParticipante(
  tx: TxRepos,
  input: { organizationId: string; channelId: string; jid: string; phoneE164: string | null },
): Promise<string | null> {
  if (input.phoneE164) {
    const porTelefono = await tx.contacts.findByPhoneE164(input.phoneE164, input.organizationId);
    if (porTelefono) return porTelefono.id;
  }
  const identities = tx.contactIdentities;
  if (!input.jid.endsWith("@lid") || !identities?.findContactIdByExternalId) return null;
  return identities.findContactIdByExternalId({ organizationId: input.organizationId, channelId: input.channelId, externalId: input.jid });
}

/**
 * Participante de un mensaje de grupo en vivo (unidad 2f, D75): aplica DP2 a su contacto y devuelve el nombre que queda para
 * él, que es el remitente del mensaje. El contacto es el de su teléfono o el de su @lid ya guardado; si no existe y su nombre
 * es real, se crea su fila (y el alias, si es un @lid). Un participante sin nombre real no crea fila: se muestra su número
 * (I-N2). Un nombre que pierde la regla no sustituye al guardado (DP2). Null si no hay un nombre real que mostrar.
 */
export async function completeParticipantFromInbound(
  tx: TxRepos,
  input: {
    organizationId: string;
    channelId: string;
    participant: InboundParticipantV1;
    occurredAt: string | Date;
    now: Date;
    newId: () => string;
  },
): Promise<string | null> {
  const { organizationId, channelId, participant, occurredAt, now } = input;
  const phoneE164 = phoneE164OfJid(participant.jid);
  const nombre = nombreEnVivo(participant.displayName, participant.displayNameRango, participant.displayNameMarca, occurredAt);
  let contactId = await contactoDelParticipante(tx, { organizationId, channelId, jid: participant.jid, phoneE164 });
  if (contactId) {
    await completeContactFromInbound(tx, organizationId, contactId, { phoneE164, nombre }, now);
  } else {
    if (nombre === null) return null;
    contactId = input.newId();
    await tx.contacts.upsert({
      id: contactId,
      organizationId,
      displayName: nombre.texto,
      displayNameRango: nombre.rango,
      displayNameMarca: nombre.marca,
      phoneE164,
      email: null,
      tags: [],
      stageId: null,
      projectId: null,
      segment: "lead",
      notesPinned: null,
      createdAt: now,
      updatedAt: now,
    });
    if (participant.jid.endsWith("@lid") && tx.contactIdentities) {
      await tx.contactIdentities.saveAlias({ organizationId, contactId, channelId, externalId: participant.jid, seenAt: now });
    }
  }
  const fila = await tx.contacts.findById(contactId, organizationId);
  return esNombreReal(fila?.displayName) ? (fila?.displayName ?? null) : null;
}
