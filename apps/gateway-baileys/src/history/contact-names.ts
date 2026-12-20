import { esNombreReal } from "@agency/core/src/identity";

/**
 * Nombres de contacto que emite Baileys (`contacts.upsert` y `contacts` de `messaging-history.set`).
 * `name` es el nombre que el usuario guardó en su agenda; `notify` es el pushName que el contacto se puso.
 * Solo se conserva un nombre real: si el evento no trae ninguno, no se inventa.
 */
export type ContactNameSource = "address_book" | "push_name";

export interface ContactName {
  jid: string;
  name: string;
  source: ContactNameSource;
}

/** Forma mínima de un contacto de Baileys (solo los campos que usamos). */
export interface RawContact {
  id?: string | null;
  name?: string | null;
  notify?: string | null;
}

/**
 * Un valor que no es nombre (handle, JID, número, marca "(sin nombre)") se descarta y se busca el siguiente (agenda,
 * pushName del contacto o del mensaje). La regla es la única de core (esNombreReal, DP3); nunca se usa el JID.
 */
export function contactNamesOf(contacts: readonly RawContact[]): ContactName[] {
  const out: ContactName[] = [];
  for (const contact of contacts) {
    const jid = contact.id?.trim();
    if (!jid) continue;
    const agenda = contact.name?.trim() ?? "";
    if (esNombreReal(agenda)) {
      out.push({ jid, name: agenda, source: "address_book" });
      continue;
    }
    const pushName = contact.notify?.trim() ?? "";
    if (esNombreReal(pushName)) out.push({ jid, name: pushName, source: "push_name" });
  }
  return out;
}
