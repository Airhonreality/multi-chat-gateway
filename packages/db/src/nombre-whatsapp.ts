import { esNombreReal } from "@agency/core";

/**
 * Nombre real de un contacto o de un chat, o null si el valor no es un nombre. Un handle ("@usuario"), un JID, la
 * marca "(sin nombre)" o un identificador numérico (también uno corto) identifican y no nombran: no se guardan.
 * El nombre real viene de notify/pushName; si no hay, el campo queda vacío.
 *
 * Es la regla de persistencia de nombres de la base: la misma función que usan core, gateway y web (esNombreReal, DP3).
 */
export function nombreRealWhatsapp(name: string | null | undefined): string | null {
  return esNombreReal(name) ? (name ?? "").trim() : null;
}
