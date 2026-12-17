import { createHash } from "node:crypto";

/**
 * Espacio de nombres fijo para las identidades de canal. NO cambiar nunca: cambiarlo
 * reasignaría los identificadores de todas las conversaciones ya guardadas.
 */
export const CHANNEL_IDENTITY_NAMESPACE = "31d7198f-81c7-4aaa-adde-34d1d514a023";

function uuidToBytes(uuid: string): Buffer {
  return Buffer.from(uuid.replace(/-/g, ""), "hex");
}

/** UUID v5 (RFC 4122 §4.3): SHA-1 del espacio de nombres seguido del nombre. */
export function uuidV5(name: string, namespace: string): string {
  const hash = createHash("sha1").update(uuidToBytes(namespace)).update(name, "utf8").digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; // versión 5
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // variante RFC 4122
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Identidad estable de un contacto externo dentro de una organización. El id externo del
 * proveedor (p. ej. un teléfono o un wa_id) no es un uuid; la base guarda este uuid en
 * `conversations.identity_id`. Misma organización e id externo, siempre el mismo uuid.
 * La unicidad por canal la sigue dando la clave (channel_id, identity_id).
 */
export function channelIdentityId(organizationId: string, externalId: string): string {
  // JSON evita ambigüedades entre organización e id externo.
  return uuidV5(JSON.stringify([organizationId, externalId]), CHANNEL_IDENTITY_NAMESPACE);
}

/**
 * Número (@s.whatsapp.net) del chat cuando llega con un @lid y el proveedor conoce su mapeo. El
 * número es el canónico: el hilo del contacto es el del número. Sin alias válido, null.
 */
export function phoneJidOfLid(externalId: string, alternate: string | null | undefined): string | null {
  if (!externalId.endsWith("@lid")) return null;
  return alternate && alternate.endsWith("@s.whatsapp.net") ? alternate : null;
}

/** Inverso de phoneE164OfJid: "+573126314409" -> "573126314409@s.whatsapp.net". Null si no es un E.164 de dígitos. */
export function phoneJidOfE164(phoneE164: string | null | undefined): string | null {
  const digits = phoneE164?.startsWith("+") ? phoneE164.slice(1) : "";
  return /^\d{6,15}$/.test(digits) ? `${digits}@s.whatsapp.net` : null;
}

/** Nombre que la bandeja muestra cuando no hay ningún nombre conocido para el contacto. */
export const SIN_NOMBRE_CONTACTO = "(sin nombre)";

/**
 * Teléfono E.164 de un JID de número ("573126314409@s.whatsapp.net" -> "+573126314409").
 * Devuelve null para cualquier otra cosa (@lid, grupos, ids de proveedor que no son JID).
 */
export function phoneE164OfJid(jid: string | null | undefined): string | null {
  if (!jid || !jid.endsWith("@s.whatsapp.net")) return null;
  const digits = jid.slice(0, jid.indexOf("@")).replace(/\D/g, "");
  return digits.length >= 6 && digits.length <= 15 ? `+${digits}` : null;
}

/**
 * Nombre provisional: vacío, la marca "(sin nombre)", un JID en bruto o un handle de usuario ("@usuario").
 * Un nombre así se puede sustituir por un nombre real; un nombre elegido a mano no es provisional.
 */
export function esNombreProvisional(name: string | null | undefined): boolean {
  const trimmed = name?.trim() ?? "";
  return (
    trimmed === "" ||
    trimmed === SIN_NOMBRE_CONTACTO ||
    trimmed.startsWith("@") ||
    /@(lid|s\.whatsapp\.net|g\.us)$/.test(trimmed)
  );
}
