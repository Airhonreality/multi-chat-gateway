import type { TxRepos } from "../application";
import type { Message } from "../domain";

/**
 * Hora de la conversación cuando un mensaje llega a un estado contable: sent, failed o unknown, o un recibo que lo
 * lleva ahí (C8, D95). Reservar un envío (queued) no cuenta, así que no se llama desde el punto de reserva.
 *
 * El instante es el del propio mensaje (createdAt en los salientes), el mismo que usa la etapa (g) al recalcular.
 * La escritura en vivo y el recálculo dan así el mismo valor, y la escritura es solo hacia arriba (greatest).
 */
export async function avanzarUltimoMensaje(
  tx: Pick<TxRepos, "conversations">,
  organizationId: string,
  message: Pick<Message, "conversationId" | "createdAt">,
): Promise<void> {
  await tx.conversations.avanzarUltimoMensaje?.(message.conversationId, organizationId, message.createdAt);
}
