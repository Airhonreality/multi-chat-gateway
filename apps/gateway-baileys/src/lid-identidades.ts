/**
 * Identidades LID de los contactos con conversación (sesión 3 de la ronda de estabilidad).
 *
 * Por qué: el almacén de mapeos de Baileys conoce el par teléfono ↔ @lid de contactos que ya tienen conversación en la
 * base, pero la base no tiene su identidad LID (contact_identities). Por eso WhatsApp muestra como filas sin conversación
 * lo que en la base es un chat existente. Este módulo lee el almacén (sin red: `useUSync: false`) para cada chat con
 * número del gateway y envía al núcleo los pares que ya conoce. El núcleo guarda el @lid solo en la conversación de ese
 * número, así que sin conversación no crea nada.
 *
 * Reglas: solo se consultan números (@s.whatsapp.net); un par sin @lid conocido no llega al servidor; una lista vacía no
 * hace ninguna llamada; los pares se envían por lotes de LID_IDENTIDADES_LOTE_MAX. Repetir el envío es seguro: el núcleo
 * no duplica identidades.
 */

/** Tope de pares por envío (igual que el contrato del núcleo). */
export const LID_IDENTIDADES_LOTE_MAX = 500;

export interface ParTelefonoLid {
  /** Número del chat (JID @s.whatsapp.net). */
  telefono: string;
  /** @lid del mismo contacto según el almacén de Baileys. */
  lid: string;
}

/**
 * Pares teléfono ↔ @lid de los chats con número. `lidDe` consulta el almacén local de un número (sin red) y devuelve su
 * @lid o null. Solo se consultan los JID de número, sin repetir; un resultado que no sea @lid se descarta.
 */
export async function recolectarMapeosLid(
  jids: readonly string[],
  lidDe: (telefono: string) => Promise<string | null>,
): Promise<ParTelefonoLid[]> {
  const telefonos = [...new Set(jids)].filter((jid) => jid.endsWith("@s.whatsapp.net"));
  const pares: ParTelefonoLid[] = [];
  for (const telefono of telefonos) {
    const lid = await lidDe(telefono);
    if (lid?.endsWith("@lid")) pares.push({ telefono, lid });
  }
  return pares;
}

/**
 * Envía los pares en lotes de LID_IDENTIDADES_LOTE_MAX, en orden. Sin pares no llama a `enviarLote`. Devuelve cuántos
 * pares se enviaron. Si un lote falla, lanza: los siguientes no se envían y la próxima resincronización lo reintenta.
 */
export async function enviarMapeosLid(
  pares: readonly ParTelefonoLid[],
  enviarLote: (lote: ParTelefonoLid[]) => Promise<void>,
): Promise<number> {
  let enviados = 0;
  for (let i = 0; i < pares.length; i += LID_IDENTIDADES_LOTE_MAX) {
    const lote = pares.slice(i, i + LID_IDENTIDADES_LOTE_MAX);
    await enviarLote(lote);
    enviados += lote.length;
  }
  return enviados;
}
