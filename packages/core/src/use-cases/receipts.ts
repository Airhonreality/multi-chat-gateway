import type {
  ApplyDeliveryStatusInput,
  ApplyDeliveryStatusOutput,
  MessageReceiptRepository,
  UseCaseResult,
} from "../application";
import { ok } from "../ports";
import { nextDeliveryStatus } from "../domain";

/**
 * Aplica un recibo de entrega del proveedor (sent, delivered, read, failed) a un mensaje saliente,
 * buscado por su id de proveedor (docs/03, 7.2). Un id desconocido no es un error: el webhook
 * responde 200 y el caso de uso lo deja como `unknown_message` para registrarlo.
 *
 * Nota de concurrencia: la lectura y la escritura son dos pasos. En mock es seguro (un solo
 * proceso). El adaptador real debe aplicar la transición con CAS sobre el estado leído
 * (docs/decisions/e7-cloud-api.md).
 */
export async function applyDeliveryStatus(
  input: ApplyDeliveryStatusInput,
  deps: { receipts: MessageReceiptRepository },
): Promise<UseCaseResult<ApplyDeliveryStatusOutput>> {
  const message = await deps.receipts.findByProviderMessageId(input.providerMessageId, input.organizationId);
  if (!message) {
    return ok({ outcome: "unknown_message", messageId: null, conversationId: null, status: null });
  }
  if (message.direction !== "outbound") {
    return ok({ outcome: "ignored", messageId: message.id, conversationId: message.conversationId, status: message.status });
  }

  const next = nextDeliveryStatus(message.status, input.status);
  if (next === null) {
    return ok({ outcome: "unchanged", messageId: message.id, conversationId: message.conversationId, status: message.status });
  }

  const reachedClient = next === "delivered" || next === "read";
  await deps.receipts.applyReceipt(message.id, input.organizationId, {
    status: next,
    deliveredAt: reachedClient ? (message.deliveredAt ?? input.occurredAt) : message.deliveredAt,
    readAt: next === "read" ? (message.readAt ?? input.occurredAt) : message.readAt,
    error:
      next === "failed"
        ? { code: input.errorCode ?? "PROVIDER_FAILED", message: "El proveedor no pudo entregar el mensaje", retryable: false }
        : message.error,
  });
  return ok({ outcome: "applied", messageId: message.id, conversationId: message.conversationId, status: next });
}
