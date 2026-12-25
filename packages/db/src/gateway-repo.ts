import { and, desc, eq, sql } from "drizzle-orm";
import { type Db, withTenant } from "./connection";
import * as schema from "./schema";
import { auditEntry, insertAuditInTx } from "./instance-repo";

/*
 * Gateways Baileys (docs/03 §7.3, docs/06 §5): alta del canal y del gateway, latidos, eventos de salud
 * (incluido el QR de vinculación) y la cola de comandos de envío.
 *
 * Los tipos de la cola son estructurales: coinciden con `GatewayCommandStore` de
 * @agency/channel-baileys-client sin importarlo, para que `db` no dependa de los adaptadores.
 */

export type GatewayHealthKind =
  | "heartbeat"
  | "qr"
  | "connected"
  | "disconnected"
  | "session_closed"
  | "suspected_block"
  | "connection_replaced";

export interface GatewayRow {
  id: string;
  organizationId: string;
  channelId: string | null;
  status: string;
  lastHeartbeatAt: Date | null;
  version: string | null;
}

/** Estado del gateway por tipo de salud. El latido solo actualiza el gateway, no añade eventos. */
const CHANNEL_STATUS_BY_HEALTH: Partial<Record<GatewayHealthKind, "active" | "degraded" | "disconnected">> = {
  connected: "active",
  disconnected: "degraded",
  suspected_block: "degraded",
  connection_replaced: "degraded",
  session_closed: "disconnected",
};

const GATEWAY_STATUS_BY_HEALTH: Partial<Record<GatewayHealthKind, "online" | "degraded" | "offline">> = {
  connected: "online",
  disconnected: "offline",
  suspected_block: "degraded",
  connection_replaced: "degraded",
  session_closed: "offline",
};

export interface NewBaileysGateway {
  organizationId: string;
  membershipId: string | null;
  gatewayId: string;
  displayName: string;
  capabilities: object;
  /** Nombre del secreto compartido (gateway.<id>.shared_secret), ya guardado. Solo va a la auditoría. */
  secretName: string;
}

export interface GatewayCommandInput {
  id: string;
  organizationId: string;
  channelId: string;
  gatewayId: string;
  jid: string;
  text: string;
  now: Date;
}

export class GatewayRepository {
  constructor(private readonly db: Db) {}

  /**
   * Conexión de servicio: el webhook identifica al gateway por su id antes de tener sesión ni
   * organización. Solo devuelve la fila para verificar la firma; no expone nada más.
   */
  async findById(gatewayId: string): Promise<GatewayRow | null> {
    const [row] = await this.db
      .select(gatewayColumns)
      .from(schema.gateways)
      .where(eq(schema.gateways.id, gatewayId))
      .limit(1);
    return row ?? null;
  }

  async findByChannel(organizationId: string, channelId: string): Promise<GatewayRow | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select(gatewayColumns)
        .from(schema.gateways)
        .where(and(eq(schema.gateways.channelId, channelId), eq(schema.gateways.organizationId, organizationId)))
        .limit(1);
      return row ?? null;
    });
  }

  /** Canal `baileys-gateway` y su gateway en una transacción, con auditoría sin valores. */
  async createBaileysGateway(input: NewBaileysGateway): Promise<{ channelId: string }> {
    return withTenant(this.db, input.organizationId, async (tx) => {
      const [channel] = await tx
        .insert(schema.channels)
        .values({
          organizationId: input.organizationId,
          provider: "baileys-gateway",
          displayName: input.displayName,
          externalAccountId: input.gatewayId,
          status: "connecting",
          capabilities: input.capabilities,
        })
        .returning({ id: schema.channels.id });
      if (!channel) throw new Error("channels: insert sin fila");
      await tx.insert(schema.gateways).values({
        id: input.gatewayId,
        organizationId: input.organizationId,
        channelId: channel.id,
        label: input.displayName,
        status: "never_connected",
      });
      await insertAuditInTx(
        tx,
        auditEntry({
          organizationId: input.organizationId,
          membershipId: input.membershipId,
          action: "channel.created",
          entityType: "channel",
          entityId: channel.id,
          after: { provider: "baileys-gateway", displayName: input.displayName, gatewayId: input.gatewayId, secret: input.secretName },
        }),
      );
      return { channelId: channel.id };
    });
  }

  /** Registro de la aceptación de riesgo del canal. Solo banderas y versión del texto: nunca valores. */
  async recordRiskAcceptance(organizationId: string, membershipId: string | null, channelId: string, textVersion: string, now: Date): Promise<void> {
    await withTenant(this.db, organizationId, (tx) =>
      insertAuditInTx(
        tx,
        auditEntry({
          organizationId,
          membershipId,
          action: "channel.baileys_risk_accepted",
          entityType: "channel",
          entityId: channelId,
          after: { disposableNumber: true, restrictionRiskAccepted: true, textVersion, acceptedAt: now.toISOString() },
        }),
      ),
    );
  }

  /** Latido del gateway (conexión de servicio, desde el webhook). Sin evento por latido: solo estado. */
  async recordHeartbeat(gatewayId: string, p: { version: string | null; connected: boolean }, now: Date): Promise<void> {
    await this.db
      .update(schema.gateways)
      .set({
        lastHeartbeatAt: now,
        version: p.version,
        status: p.connected ? "online" : "degraded",
        updatedAt: now,
      })
      .where(eq(schema.gateways.id, gatewayId));
  }

  /**
   * Evento de salud de un gateway. El QR se guarda como evento `gateway.qr` y sustituye al anterior
   * (queda uno solo). Los demás eventos van a la auditoría sin el QR ni valores de secretos.
   */
  async recordHealth(
    organizationId: string,
    channelId: string,
    gatewayId: string,
    type: Exclude<GatewayHealthKind, "heartbeat">,
    detail: Record<string, unknown>,
    now: Date,
  ): Promise<void> {
    await withTenant(this.db, organizationId, async (tx) => {
      if (type === "qr") {
        await tx
          .delete(schema.channelHealthEvents)
          .where(and(eq(schema.channelHealthEvents.channelId, channelId), eq(schema.channelHealthEvents.kind, "gateway.qr")));
      }
      await tx.insert(schema.channelHealthEvents).values({ channelId, kind: `gateway.${type}`, detail, occurredAt: now });
      if (type !== "qr") {
        await insertAuditInTx(
          tx,
          auditEntry({ organizationId, membershipId: null, action: `channel.gateway_${type}`, entityType: "channel", entityId: channelId, after: detail }),
        );
      }
      const channelStatus = CHANNEL_STATUS_BY_HEALTH[type];
      if (channelStatus) {
        await tx
          .update(schema.channels)
          .set({ status: channelStatus, updatedAt: now })
          .where(and(eq(schema.channels.id, channelId), eq(schema.channels.organizationId, organizationId)));
      }
      const gatewayStatus = GATEWAY_STATUS_BY_HEALTH[type];
      if (gatewayStatus) {
        await tx
          .update(schema.gateways)
          .set({ status: gatewayStatus, updatedAt: now })
          .where(and(eq(schema.gateways.id, gatewayId), eq(schema.gateways.organizationId, organizationId)));
      }
    });
  }

  /** QR más reciente del canal, si lo hay. La UI decide si ya caducó (el QR dura unos segundos). */
  async latestQr(organizationId: string, channelId: string): Promise<{ qr: string; occurredAt: Date } | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select({ detail: schema.channelHealthEvents.detail, occurredAt: schema.channelHealthEvents.occurredAt })
        .from(schema.channelHealthEvents)
        .where(and(eq(schema.channelHealthEvents.channelId, channelId), eq(schema.channelHealthEvents.kind, "gateway.qr")))
        .orderBy(desc(schema.channelHealthEvents.occurredAt))
        .limit(1);
      const qr = row && typeof (row.detail as { qr?: unknown }).qr === "string" ? (row.detail as { qr: string }).qr : null;
      return qr && row ? { qr, occurredAt: row.occurredAt } : null;
    });
  }

  /** Cola de comandos con el contexto de la organización (encolar, consultar, cancelar). */
  commandStore(): GatewayCommandStoreDb {
    return new GatewayCommandStoreDb(this.db);
  }
}

const gatewayColumns = {
  id: schema.gateways.id,
  organizationId: schema.gateways.organizationId,
  channelId: schema.gateways.channelId,
  status: schema.gateways.status,
  lastHeartbeatAt: schema.gateways.lastHeartbeatAt,
  version: schema.gateways.version,
};

type CommandRow = typeof schema.gatewayCommands.$inferSelect;

function toRecord(row: CommandRow) {
  return {
    id: row.id,
    organizationId: row.organizationId,
    channelId: row.channelId,
    gatewayId: row.gatewayId,
    jid: row.jid,
    text: row.text,
    status: row.status,
    providerMessageId: row.providerMessageId,
    errorCode: row.errorCode,
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
    ackedAt: row.ackedAt,
  };
}

export type GatewayCommandRecordRow = ReturnType<typeof toRecord>;

/**
 * Implementación de `GatewayCommandStore` sobre Postgres. enqueue/find/cancel van con contexto de
 * organización (RLS); claim/ack los hace el gateway, que se identifica por gatewayId, así que usan la
 * conexión de servicio (como el reclamo del outbox).
 */
export class GatewayCommandStoreDb {
  constructor(private readonly db: Db) {}

  async enqueue(cmd: GatewayCommandInput): Promise<{ created: boolean }> {
    return withTenant(this.db, cmd.organizationId, async (tx) => {
      const rows = await tx
        .insert(schema.gatewayCommands)
        .values({
          id: cmd.id,
          organizationId: cmd.organizationId,
          channelId: cmd.channelId,
          gatewayId: cmd.gatewayId,
          jid: cmd.jid,
          text: cmd.text,
          status: "queued",
          createdAt: cmd.now,
        })
        .onConflictDoNothing({ target: schema.gatewayCommands.id })
        .returning({ id: schema.gatewayCommands.id });
      return { created: rows.length === 1 };
    });
  }

  async find(id: string, organizationId: string): Promise<GatewayCommandRecordRow | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.gatewayCommands)
        .where(and(eq(schema.gatewayCommands.id, id), eq(schema.gatewayCommands.organizationId, organizationId)));
      return row ? toRecord(row) : null;
    });
  }

  async cancelIfQueued(id: string, organizationId: string, now: Date): Promise<boolean> {
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .update(schema.gatewayCommands)
        .set({ status: "cancelled", ackedAt: now, text: null })
        .where(
          and(
            eq(schema.gatewayCommands.id, id),
            eq(schema.gatewayCommands.organizationId, organizationId),
            eq(schema.gatewayCommands.status, "queued"),
          ),
        )
        .returning({ id: schema.gatewayCommands.id });
      return rows.length === 1;
    });
  }

  /** Reclamo atómico (FOR UPDATE SKIP LOCKED): dos consultas simultáneas no reciben el mismo comando. */
  async claim(gatewayId: string, limit: number, now: Date): Promise<GatewayCommandRecordRow[]> {
    const rows = await this.db
      .update(schema.gatewayCommands)
      .set({ status: "delivered", deliveredAt: now })
      .where(
        sql`${schema.gatewayCommands.id} in (
          select id from gateway_commands
           where gateway_id = ${gatewayId} and status = 'queued'
           order by created_at
           limit ${limit}
           for update skip locked
        )`,
      )
      .returning();
    return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(toRecord);
  }

  /**
   * Barrido de comandos `delivered` sin acuse: pasan a `unknown` con código DELIVERED_TIMEOUT (el mismo que
   * DELIVERED_TIMEOUT_CODE de channel-baileys-client). Nunca vuelven a `queued`: no hay reenvío automático.
   * Un acuse tardío tras el barrido no aplica (ack exige `delivered`).
   */
  async reapDelivered(cutoff: Date, now: Date): Promise<number> {
    const rows = await this.db
      .update(schema.gatewayCommands)
      .set({ status: "unknown", errorCode: "DELIVERED_TIMEOUT", ackedAt: now, text: null })
      .where(and(eq(schema.gatewayCommands.status, "delivered"), sql`${schema.gatewayCommands.deliveredAt} <= ${cutoff}`))
      .returning({ id: schema.gatewayCommands.id });
    return rows.length;
  }

  /** Acuse del gateway. Solo si el comando es suyo y está entregado; el texto se borra. */
  async ack(
    gatewayId: string,
    id: string,
    result: { status: "sent"; providerMessageId: string } | { status: "unknown"; code: string } | { status: "not_sent"; code: string },
    now: Date,
  ): Promise<boolean> {
    const patch =
      result.status === "sent"
        ? { status: "sent" as const, providerMessageId: result.providerMessageId, errorCode: null }
        : result.status === "unknown"
          ? { status: "unknown" as const, providerMessageId: null, errorCode: result.code }
          : { status: "rejected" as const, providerMessageId: null, errorCode: result.code };
    const rows = await this.db
      .update(schema.gatewayCommands)
      .set({ ...patch, ackedAt: now, text: null })
      .where(
        and(
          eq(schema.gatewayCommands.id, id),
          eq(schema.gatewayCommands.gatewayId, gatewayId),
          eq(schema.gatewayCommands.status, "delivered"),
        ),
      )
      .returning({ id: schema.gatewayCommands.id });
    return rows.length === 1;
  }
}
