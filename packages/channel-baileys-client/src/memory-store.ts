import { DELIVERED_TIMEOUT_CODE, type GatewayCommandRecord, type GatewayCommandStore, type NewGatewayCommand } from "./command-store";
import type { GatewayAckResult } from "./protocol";

/**
 * Cola de comandos en memoria. Para pruebas y para el contenedor mock; la instancia real usa la tabla
 * `gateway_commands` (packages/db). Mismo contrato que la implementación de base.
 */
export class MemoryGatewayCommandStore implements GatewayCommandStore {
  private readonly rows = new Map<string, GatewayCommandRecord>();

  async enqueue(command: NewGatewayCommand): Promise<{ created: boolean }> {
    if (this.rows.has(command.id)) return { created: false };
    this.rows.set(command.id, {
      id: command.id,
      organizationId: command.organizationId,
      channelId: command.channelId,
      gatewayId: command.gatewayId,
      jid: command.jid,
      text: command.text,
      status: "queued",
      providerMessageId: null,
      errorCode: null,
      createdAt: command.now,
      deliveredAt: null,
      ackedAt: null,
    });
    return { created: true };
  }

  async find(id: string, organizationId: string): Promise<GatewayCommandRecord | null> {
    const row = this.rows.get(id);
    return row && row.organizationId === organizationId ? { ...row } : null;
  }

  async cancelIfQueued(id: string, organizationId: string, now: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.organizationId !== organizationId || row.status !== "queued") return false;
    row.status = "cancelled";
    row.ackedAt = now;
    return true;
  }

  async claim(gatewayId: string, limit: number, now: Date): Promise<GatewayCommandRecord[]> {
    const queued = [...this.rows.values()]
      .filter((r) => r.gatewayId === gatewayId && r.status === "queued")
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, limit);
    for (const row of queued) {
      row.status = "delivered";
      row.deliveredAt = now;
    }
    return queued.map((r) => ({ ...r }));
  }

  async reapDelivered(cutoff: Date, now: Date): Promise<number> {
    let cambiados = 0;
    for (const row of this.rows.values()) {
      if (row.status !== "delivered" || row.deliveredAt === null || row.deliveredAt > cutoff) continue;
      row.status = "unknown";
      row.errorCode = DELIVERED_TIMEOUT_CODE;
      row.ackedAt = now;
      row.text = null;
      cambiados += 1;
    }
    return cambiados;
  }

  async ack(gatewayId: string, id: string, result: GatewayAckResult, now: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.gatewayId !== gatewayId || row.status !== "delivered") return false;
    row.ackedAt = now;
    row.text = null;
    if (result.status === "sent") {
      row.status = "sent";
      row.providerMessageId = result.providerMessageId;
    } else if (result.status === "unknown") {
      row.status = "unknown";
      row.errorCode = result.code;
    } else {
      row.status = "rejected";
      row.errorCode = result.code;
    }
    return true;
  }

  /** Solo para pruebas: estado actual de un comando. */
  snapshot(id: string): GatewayCommandRecord | undefined {
    const row = this.rows.get(id);
    return row ? { ...row } : undefined;
  }
}
