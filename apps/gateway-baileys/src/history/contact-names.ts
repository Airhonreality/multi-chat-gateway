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
  /**
   * Marca de DP2 en ms. Un contacto no trae tiempo propio: su marca es el momento en que llegó el evento (D64), que
   * pasa de forma explícita quien lo recibe. La tienda la guarda tal cual.
   */
  marca: number;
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
 * `recibidoMs` es el momento de recepción del evento (D64): la marca de todos los nombres que devuelve.
 */
export function contactNamesOf(contacts: readonly RawContact[], recibidoMs: number): ContactName[] {
  const out: ContactName[] = [];
  for (const contact of contacts) {
    const jid = contact.id?.trim();
    if (!jid) continue;
    const agenda = contact.name?.trim() ?? "";
    if (esNombreReal(agenda)) {
      out.push({ jid, name: agenda, source: "address_book", marca: recibidoMs });
      continue;
    }
    const pushName = contact.notify?.trim() ?? "";
    if (esNombreReal(pushName)) out.push({ jid, name: pushName, source: "push_name", marca: recibidoMs });
  }
  return out;
}
