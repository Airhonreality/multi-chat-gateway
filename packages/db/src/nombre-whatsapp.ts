/**
 * Marca de "sin nombre" que escribe el núcleo cuando no hay ningún nombre para un contacto. No es un nombre.
 */
const MARCA_SIN_NOMBRE = "(sin nombre)";

/** Sufijos de JID de WhatsApp (dispositivo, número, grupo y difusión): identifican, no nombran. */
const SUFIJO_JID = /@(lid|s\.whatsapp\.net|g\.us|broadcast)$/;

/**
 * Nombre real de un contacto o de un chat, o null si el valor no es un nombre. Un handle ("@usuario"), un JID,
 * la marca "(sin nombre)" o un identificador numérico (un número de teléfono) identifican y no nombran: no se
 * guardan como nombre. El nombre real viene de notify/pushName; si no hay, el campo queda vacío.
 *
 * Es la regla única de persistencia de nombres: la usan los repositorios de db antes de escribir.
 */
export function nombreRealWhatsapp(name: string | null | undefined): string | null {
  const limpio = name?.trim() ?? "";
  if (limpio === "" || limpio === MARCA_SIN_NOMBRE) return null;
  if (limpio.startsWith("@") || SUFIJO_JID.test(limpio)) return null;
  // Un número de teléfono (con o sin +, espacios, guiones o paréntesis) es un identificador, no un nombre.
  const digitos = limpio.replace(/[\s()+.-]/g, "");
  if (/^\d{6,15}$/.test(digitos)) return null;
  return limpio;
}
