import type { MessageStatus } from "@agency/contracts";

/** Estados de proveedor que llegan en webhooks de estado y que el sistema aplica. */
export type ProviderReceiptStatus = "sent" | "delivered" | "read" | "failed";

const RANK: Partial<Record<MessageStatus, number>> = {
  queued: 0,
  sending: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

/**
 * Regla de avance monótono de `messages.status`. Devuelve el nuevo estado o null si
 * el recibo no debe aplicarse. Nunca retrocede (read no pasa a delivered) y `failed`
 * es terminal salvo que el mensaje aún no esté entregado: un `failed` llegado después
 * de `delivered` o `read` se ignora.
 */
export function nextStatus(current: MessageStatus, incoming: ProviderReceiptStatus): MessageStatus | null {
  if (current === "failed") return null;
  if (incoming === "failed") {
    return current === "delivered" || current === "read" ? null : "failed";
  }
  const currentRank = RANK[current] ?? -1;
  const incomingRank = RANK[incoming]!;
  return incomingRank > currentRank ? incoming : null;
}
