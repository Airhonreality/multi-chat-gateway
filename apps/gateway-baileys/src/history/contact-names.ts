import type { WAMessage } from "@whiskeysockets/baileys";
import { esNombreReal } from "@agency/core/src/identity";
import { segundosDeMensaje } from "../message-time";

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

/** Datos de un mensaje que su observación de nombre necesita (unidad 2e). */
export interface MensajeParaNombre {
  /** Chat del mensaje (remoteJid). Un grupo termina en @g.us. */
  jid: string;
  /** Participante del grupo (key.participant). En un grupo sin participante no hay observación. */
  participant: string | null | undefined;
  /** Mensaje propio: su pushName es el nuestro, no el del contacto. */
  fromMe: boolean;
  pushName: string | null | undefined;
  /** Marca de la hora del mensaje en ms, o null si no trae una hora válida. */
  marcaMs: number | null;
}

/**
 * Observación de nombre de un mensaje (DP2, unidad 2e, D72): su pushName, de rango 1 (push_name), con la marca de su hora.
 * El sujeto es el participante en un grupo (nunca el JID del grupo) y el propio chat en un individual. No hay observación si:
 * el mensaje es propio (fromMe); es un estado (status@broadcast, D4); el pushName no es nombre real (DP3); falta la hora
 * (no se fecha por recepción, D69); o es de grupo sin participante.
 */
export function observacionDeMensaje(mensaje: MensajeParaNombre): ContactName | null {
  if (mensaje.fromMe || mensaje.marcaMs === null || mensaje.jid.endsWith("@broadcast")) return null;
  const sujeto = (mensaje.jid.endsWith("@g.us") ? mensaje.participant : mensaje.jid)?.trim() ?? "";
  if (!sujeto) return null;
  const name = (mensaje.pushName ?? "").trim();
  if (!esNombreReal(name)) return null;
  return { jid: sujeto, name, source: "push_name", marca: mensaje.marcaMs };
}

/** Observaciones de nombre de los mensajes de un lote de historial: una por mensaje que la tenga (ver observacionDeMensaje). */
export function nombresDeMensajes(messages: readonly WAMessage[]): ContactName[] {
  const out: ContactName[] = [];
  for (const message of messages) {
    const segundos = segundosDeMensaje(message.messageTimestamp);
    const observacion = observacionDeMensaje({
      jid: message.key.remoteJid ?? "",
      participant: message.key.participant,
      fromMe: message.key.fromMe === true,
      pushName: message.pushName,
      marcaMs: segundos === null ? null : segundos * 1000,
    });
    if (observacion) out.push(observacion);
  }
  return out;
}
