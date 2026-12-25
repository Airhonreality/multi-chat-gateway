import { phoneJidOfLid as phoneJidOfLidCanonico } from "@agency/core/src/identity";

/**
 * Teléfono (@s.whatsapp.net) de un remitente @lid (C5 de la ronda de estabilidad).
 * Primero el alias que trae el propio mensaje (`key.remoteJidAlt` / `key.participantAlt`), que es lo más reciente.
 * El almacén de Baileys solo se consulta si el mensaje no trae un alias válido.
 */
export async function telefonoDeLid(
  lid: string,
  alias: string | null | undefined,
  consultarAlmacen: (lid: string) => Promise<string | null>,
): Promise<string | null> {
  if (!lid.endsWith("@lid")) return null;
  if (alias?.endsWith("@s.whatsapp.net")) return phoneJidOfLidCanonico(lid, alias);
  return phoneJidOfLidCanonico(lid, await consultarAlmacen(lid));
}

/**
 * @lid de un número (@s.whatsapp.net) según el almacén de Baileys: la búsqueda inversa de `telefonoDeLid`. Null si el
 * JID no es un número o el almacén no conoce su mapeo. Solo consulta el almacén local (sin red).
 */
export async function lidDeTelefono(
  telefono: string,
  consultarAlmacen: (telefono: string) => Promise<string | null>,
): Promise<string | null> {
  if (!telefono.endsWith("@s.whatsapp.net")) return null;
  const lid = await consultarAlmacen(telefono);
  return lid?.endsWith("@lid") ? lid : null;
}
