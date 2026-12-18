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
 * Un texto que sirve como nombre para mostrar. No lo son: vacío, un handle de usuario ("@usuario"), un JID en bruto
 * ("…@lid", "…@s.whatsapp.net", "…@g.us") ni un identificador numérico o teléfono ("5215512345678", "+52 55 1234 5678").
 * Un valor así se descarta y se busca el siguiente (agenda, pushName del contacto o del mensaje). Nunca se usa el JID.
 */
export function esNombreUtil(name: string | null | undefined): boolean {
  const trimmed = name?.trim() ?? "";
  if (trimmed === "") return false;
  if (trimmed.startsWith("@")) return false;
  if (/@(lid|s\.whatsapp\.net|g\.us|broadcast)$/.test(trimmed)) return false;
  if (/^[+\d\s().-]+$/.test(trimmed)) return false;
  return true;
}

export function contactNamesOf(contacts: readonly RawContact[]): ContactName[] {
  const out: ContactName[] = [];
  for (const contact of contacts) {
    const jid = contact.id?.trim();
    if (!jid) continue;
    const agenda = contact.name?.trim() ?? "";
    if (esNombreUtil(agenda)) {
      out.push({ jid, name: agenda, source: "address_book" });
      continue;
    }
    const pushName = contact.notify?.trim() ?? "";
    if (esNombreUtil(pushName)) out.push({ jid, name: pushName, source: "push_name" });
  }
  return out;
}
