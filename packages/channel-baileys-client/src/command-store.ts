import type { GatewayAckResult } from "./protocol";

/*
 * Cola de comandos de envío entre el núcleo y el gateway (respaldo por consulta, docs/03 §7.3).
 * El núcleo escribe un comando por mensaje (id = clientRef) y espera su acuse; el gateway lo
 * reclama con GET /api/gateway/commands y lo acusa con POST /api/gateway/acks.
 *
 * Estados: queued -> delivered -> sent | unknown | rejected. Un comando que sigue `queued` al
 * agotarse la espera se cancela: el gateway nunca lo verá. Uno ya `delivered` no se cancela.
 */

export type GatewayCommandStatus = "queued" | "delivered" | "sent" | "unknown" | "rejected" | "cancelled";

export interface GatewayCommandRecord {
  id: string;
  organizationId: string;
  channelId: string;
  gatewayId: string;
  jid: string;
  /** null después del acuse: la cola no conserva el texto enviado. */
  text: string | null;
  status: GatewayCommandStatus;
  providerMessageId: string | null;
  errorCode: string | null;
  createdAt: Date;
  deliveredAt: Date | null;
  ackedAt: Date | null;
}

export interface NewGatewayCommand {
  id: string;
  organizationId: string;
  channelId: string;
  gatewayId: string;
  jid: string;
  text: string;
  now: Date;
}

export interface GatewayCommandStore {
  /** Idempotente por id: si ya existe, no crea otro y devuelve `created: false`. */
  enqueue(command: NewGatewayCommand): Promise<{ created: boolean }>;
  find(id: string, organizationId: string): Promise<GatewayCommandRecord | null>;
  /** Cancela solo si sigue `queued`. Devuelve true si lo cancela. */
  cancelIfQueued(id: string, organizationId: string, now: Date): Promise<boolean>;
  /** Reclama hasta `limit` comandos `queued` del gateway, en orden de llegada, pasándolos a `delivered`. */
  claim(gatewayId: string, limit: number, now: Date): Promise<GatewayCommandRecord[]>;
  /**
   * Registra el acuse. Solo si el comando pertenece al gateway indicado y está `delivered`.
   * Devuelve false si no aplica (desconocido, de otro gateway o ya acusado).
   */
  ack(gatewayId: string, id: string, result: GatewayAckResult, now: Date): Promise<boolean>;
  /**
   * Pasa a `unknown` los comandos `delivered` cuyo reclamo es anterior a `cutoff` (el gateway no acusó).
   * Nunca los devuelve a `queued` ni los reenvía. Devuelve cuántos cambió.
   */
  reapDelivered(cutoff: Date, now: Date): Promise<number>;
}

/** Plazo tras el cual un comando `delivered` sin acuse se da por desconocido. Muy por encima del acuse normal. */
export const GATEWAY_DELIVERED_TIMEOUT_MS = 10 * 60_000;

/** Código que deja el barrido en un comando sin acuse. */
export const DELIVERED_TIMEOUT_CODE = "DELIVERED_TIMEOUT";

/** Barrido de comandos `delivered` sin acuse (cron). Usa el reloj inyectado para ser determinista. */
export function reapStaleDeliveredCommands(store: GatewayCommandStore, now: Date): Promise<number> {
  return store.reapDelivered(new Date(now.getTime() - GATEWAY_DELIVERED_TIMEOUT_MS), now);
}
