/**
 * Los estados de WhatsApp (historias) llegan con remoteJid `status@broadcast`. No son la conversación de un
 * contacto: no deben crear conversación ni aparecer en la bandeja.
 */
export function esEstadoWhatsapp(jid: string | null | undefined): boolean {
  return typeof jid === "string" && (jid === "status@broadcast" || jid.endsWith("@broadcast"));
}
