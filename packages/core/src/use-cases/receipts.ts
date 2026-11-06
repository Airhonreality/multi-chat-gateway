import type {
  ApplyDeliveryStatusInput,
  ApplyDeliveryStatusOutput,
  TxRepos,
  UowPorts,
  UseCaseResult,
} from "../application";
import { ok } from "../ports";
import { nextDeliveryStatus } from "../domain";

/**
 * Aplica un recibo de entrega del proveedor (sent, delivered, read, failed) a un mensaje saliente,
 * buscado por su id de proveedor (docs/03, 7.2). Un id desconocido no es un error: el webhook
 * responde 200 y el caso de uso lo deja como `unknown_message` para registrarlo.
 *
 * Unidad de trabajo: la lectura, la transición y la traza en `message_receipts` se confirman
 * juntas. En Postgres la búsqueda del mensaje bloquea su fila (FOR UPDATE), así que dos recibos
 * del mismo mensaje se aplican en serie y el segundo ve el estado del primero.
 */
export async function applyDeliveryStatus(
  input: ApplyDeliveryStatusInput,
  deps: UowPorts,
): Promise<UseCaseResult<ApplyDeliveryStatusOutput>> {
  const output = await deps.uow.run((tx) => applyInTx(tx, input));
  return ok(output);
}

async function applyInTx(
  tx: Pick<TxRepos, "receipts">,
  input: ApplyDeliveryStatusInput,
): Promise<ApplyDeliveryStatusOutput> {
  const message = await tx.receipts.findByProviderMessageId(input.providerMessageId, input.organizationId);
  if (!message) {
    return { outcome: "unknown_message", messageId: null, conversationId: null, status: null };
  }
  if (message.direction !== "outbound") {
    return { outcome: "ignored", messageId: message.id, conversationId: message.conversationId, status: message.status };
  }

  const next = nextDeliveryStatus(message.status, input.status);
  if (next === null) {
    return { outcome: "unchanged", messageId: message.id, conversationId: message.conversationId, status: message.status };
  }

  const reachedClient = next === "delivered" || next === "read";
  await tx.receipts.applyReceipt(message.id, input.organizationId, {
    status: next,
    deliveredAt: reachedClient ? (message.deliveredAt ?? input.occurredAt) : message.deliveredAt,
    readAt: next === "read" ? (message.readAt ?? input.occurredAt) : message.readAt,
    error:
      next === "failed"
        ? { code: input.errorCode ?? "PROVIDER_FAILED", message: "El proveedor no pudo entregar el mensaje", retryable: false }
        : message.error,
  });
  return { outcome: "applied", messageId: message.id, conversationId: message.conversationId, status: next };
}
