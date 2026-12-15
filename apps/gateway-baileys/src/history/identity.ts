/**
 * Identidad de chats para el historial bajo demanda. WhatsApp identifica a un contacto de dos formas:
 * número (`<pn>@s.whatsapp.net`) o identificador de privacidad (`<lid>@lid`). Si se pide historial por
 * @lid, WhatsApp puede devolver mensajes del número y viceversa; por eso, cuando el mapeo es conocido,
 * la petición se hace por número.
 */

export const LID_SUFFIX = "@lid";
export const PN_SUFFIX = "@s.whatsapp.net";

/** Busca el número (JID @s.whatsapp.net) de un @lid. Solo lectura local: no hace red. */
export type PnLookup = (lid: string) => Promise<string | null>;

export interface RequestJid {
  /** JID con el que se hace la petición de historial. */
  requestJid: string;
  /** Número resuelto, o null si no hubo resolución (se mantiene el @lid). */
  pnJid: string | null;
}

/**
 * Enmascara la parte numérica de un JID para logs: se conservan 4 primeras y 4 últimas cifras de los
 * últimos 10 dígitos (sin código de país), p. ej. 573126314409 -> "3126***4409".
 */
export function maskUser(user: string): string {
  const digits = user.replace(/\D/g, "");
  if (digits.length < 8) return "***";
  const national = digits.length > 10 ? digits.slice(-10) : digits;
  return `${national.slice(0, 4)}***${national.slice(-4)}`;
}

/** Enmascara un JID completo conservando el dominio: "573126314409@s.whatsapp.net" -> "3126***4409@s.whatsapp.net". */
export function maskJid(jid: string): string {
  const at = jid.indexOf("@");
  if (at <= 0) return "***";
  // Quita el sufijo de dispositivo (":0") antes de enmascarar.
  const user = jid.slice(0, at).split(":")[0] ?? "";
  return `${maskUser(user)}${jid.slice(at)}`;
}

/**
 * Decide con qué JID pedir historial. Solo cambia @lid con número conocido; cualquier otro JID, o un @lid
 * sin mapeo, se devuelve tal cual. Un fallo del almacén de mapeos se trata como "sin número".
 */
export async function resolveRequestJid(jid: string, lookup: PnLookup): Promise<RequestJid> {
  if (!jid.endsWith(LID_SUFFIX)) return { requestJid: jid, pnJid: null };
  let pn: string | null;
  try {
    pn = await lookup(jid);
  } catch {
    pn = null;
  }
  if (!pn || !pn.endsWith(PN_SUFFIX)) return { requestJid: jid, pnJid: null };
  return { requestJid: pn, pnJid: pn };
}

/**
 * JID al que enviar. Un @lid con número conocido se envía por su número: WhatsApp no entrega a un
 * @lid sin dispositivos registrados. Un JID sin dominio se toma como número de WhatsApp.
 */
export async function resolveSendJid(jid: string, lookup: PnLookup): Promise<string> {
  const withDomain = jid.includes("@") ? jid : `${jid}${PN_SUFFIX}`;
  const { requestJid } = await resolveRequestJid(withDomain, lookup);
  return requestJid;
}
