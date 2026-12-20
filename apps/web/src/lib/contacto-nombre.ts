import { SIN_NOMBRE_CONTACTO } from "@agency/core";
import { nombreRealWhatsapp } from "@agency/db";

/**
 * Nombre que muestra la UI para un contacto: su nombre real; si no tiene, su teléfono; si tampoco, "(sin nombre)" (I-N2).
 * Un handle, un número o la marca "(sin nombre)" no se muestran como nombre, también en datos antiguos.
 */
export function nombreVisibleContacto(contacto: { displayName: string | null; phoneE164: string | null }): string {
  return nombreRealWhatsapp(contacto.displayName) ?? contacto.phoneE164 ?? SIN_NOMBRE_CONTACTO;
}
