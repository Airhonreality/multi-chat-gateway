import type { HistoryMessageRepository } from "../application";
import type { Message } from "../domain";
import { colocarEnOrden, instanteDeOrden } from "../pipeline/orden-historial";

/**
 * Coloca un mensaje recién guardado en su posición cronológica del chat (R2, D111). La usan la ingesta de historial y la
 * ingesta en vivo: así la misma entrada da los mismos seq por cualquiera de los dos caminos (criterio C3).
 *
 * Si no hay mensajes posteriores no escribe nada (es lo habitual). Si los hay, reasigna solo sus seq y el del nuevo,
 * dentro del mismo conjunto de valores (ver colocarEnOrden).
 *
 * Devuelve true si reasignó seq de mensajes que ya existían, es decir, si el mensaje llegó fuera de orden. Quien emite
 * realtime lo usa para avisar a la interfaz de que el chat cambió de orden.
 */
export async function colocarMensajeEnOrden(
  history: HistoryMessageRepository,
  conversationId: string,
  organizationId: string,
  message: Message,
): Promise<boolean> {
  const posteriores = await history.listFromInstant(conversationId, organizationId, instanteDeOrden(message));
  const asignaciones = colocarEnOrden(
    {
      id: message.id,
      occurredAt: message.occurredAt,
      createdAt: message.createdAt,
      providerMessageId: message.providerMessageId,
      seq: message.seq,
    },
    posteriores,
  );
  if (asignaciones.length === 0) return false;
  await history.assignSeqs(conversationId, organizationId, asignaciones);
  return true;
}
