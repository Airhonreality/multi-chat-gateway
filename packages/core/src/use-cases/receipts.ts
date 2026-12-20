import type {
  ApplyDeliveryStatusInput,
  ApplyDeliveryStatusOutput,
  PendingReceipt,
  TxRepos,
  UowPorts,
  UseCaseResult,
} from "../application";
import type { Message } from "../domain";
import { ok } from "../ports";
import { nextDeliveryStatus } from "../domain";
import { avanzarUltimoMensaje } from "./ultimo-mensaje";

/** Orden de los recibos con la misma hora: el de menor avance primero. */
const RANK: Record<PendingReceipt["status"], number> = { sent: 0, delivered: 1, read: 2, failed: 3 };

/**
 * Aplica un recibo de entrega del proveedor (sent, delivered, read, failed) a un mensaje saliente,
 * buscado por su id de proveedor (docs/03, 7.2).
 *
 * Carrera con el relay: el proveedor puede notificar un estado antes de que el relay guarde el
 * wamid del mensaje. Entonces el recibo se guarda como pendiente (`outcome: "pending"`) y el relay
 * lo aplica al guardar el id, en orden de `occurredAt` y respetando la máquina de estados. Ver
 * `drainPendingReceipts`. Para que ninguno de los dos caminos pierda el recibo, ambos toman el
 * bloqueo `lockProviderMessageId` antes de mirar la base.
 *
 * Unidad de trabajo: bloqueo, lectura, transición, traza y recibos pendientes se confirman juntos.
 */
export async function applyDeliveryStatus(
  input: ApplyDeliveryStatusInput,
  deps: UowPorts,
): Promise<UseCaseResult<ApplyDeliveryStatusOutput>> {
  const output = await deps.uow.run((tx) => applyInTx(tx, input));
  return ok(output);
}

async function applyInTx(
  tx: Pick<TxRepos, "receipts" | "conversations">,
  input: ApplyDeliveryStatusInput,
): Promise<ApplyDeliveryStatusOutput> {
  const receipt: PendingReceipt = {
    status: input.status,
    occurredAt: input.occurredAt,
    errorCode: input.errorCode,
  };
  await tx.receipts.lockProviderMessageId(input.organizationId, input.providerMessageId);
  const message = await tx.receipts.findByProviderMessageId(input.providerMessageId, input.organizationId);
  if (!message) {
    // El mensaje aún no tiene wamid (o no es nuestro): se guarda a la espera del relay.
    await tx.receipts.recordPending(input.organizationId, input.providerMessageId, receipt);
    return { outcome: "pending", messageId: null, conversationId: null, status: null };
  }
  if (message.direction !== "outbound") {
    return { outcome: "ignored", messageId: message.id, conversationId: message.conversationId, status: message.status };
  }

  const queued = await tx.receipts.takePending(input.organizationId, input.providerMessageId);
  const { current, changed } = await applyReceipts(tx, input.organizationId, message, [...queued, receipt]);
  return {
    outcome: changed.has(receipt) ? "applied" : "unchanged",
    messageId: message.id,
    conversationId: message.conversationId,
    status: current.status,
  };
}

/**
 * Aplica los recibos pendientes de un id de proveedor al mensaje que acaba de recibirlo. Lo llama
 * el relay dentro de su unidad de trabajo, después de guardar el wamid y el estado `sent`.
 */
export async function drainPendingReceipts(
  tx: Pick<TxRepos, "receipts" | "messages" | "conversations">,
  organizationId: string,
  messageId: string,
  providerMessageId: string,
): Promise<void> {
  const message = await tx.messages.findById(messageId, organizationId);
  if (!message) return;
  const queued = await tx.receipts.takePending(organizationId, providerMessageId);
  if (queued.length === 0) return;
  await applyReceipts(tx, organizationId, message, queued);
}

/**
 * Aplica recibos en orden cronológico (occurredAt, luego RANK). Cada uno pasa por la máquina de
 * estados sobre el estado que dejó el anterior: un recibo que no avanza no cambia nada.
 */
async function applyReceipts(
  tx: Pick<TxRepos, "receipts" | "conversations">,
  organizationId: string,
  message: Message,
  receipts: PendingReceipt[],
): Promise<{ current: Message; changed: Set<PendingReceipt> }> {
  const ordered = [...receipts].sort(
    (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || RANK[a.status] - RANK[b.status],
  );
  let current = message;
  const changed = new Set<PendingReceipt>();
  for (const receipt of ordered) {
    const next = nextDeliveryStatus(current.status, receipt.status);
    if (next === null) continue;
    const reachedClient = next === "delivered" || next === "read";
    const patch = {
      status: next,
      deliveredAt: reachedClient ? (current.deliveredAt ?? receipt.occurredAt) : current.deliveredAt,
      readAt: next === "read" ? (current.readAt ?? receipt.occurredAt) : current.readAt,
      error:
        next === "failed"
          ? { code: receipt.errorCode ?? "PROVIDER_FAILED", message: "El proveedor no pudo entregar el mensaje", retryable: false }
          : current.error,
    };
    await tx.receipts.applyReceipt(current.id, organizationId, patch);
    // Llegar a fallido o a enviado cuenta para la hora de la conversación (C8, D95), aunque el relay no lo haya visto.
    if (next === "sent" || next === "failed") await avanzarUltimoMensaje(tx, organizationId, current);
    current = { ...current, ...patch };
    changed.add(receipt);
  }
  return { current, changed };
}
