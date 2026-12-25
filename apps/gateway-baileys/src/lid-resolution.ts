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
