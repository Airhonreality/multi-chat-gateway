import { and, asc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { type Db, withTenant } from "./connection";
import * as schema from "./schema";

/*
 * Códigos de dispositivo del gateway (ADR-017). Persistencia de los códigos de alta: solo se guarda el hash
 * del código. Todas las operaciones van en `withTenant` (RLS sobre `gateway_device_codes`).
 *
 * Las transiciones son condicionales (UPDATE ... WHERE estado esperado) para que un único uso sea real aunque
 * dos peticiones lleguen a la vez: solo una gana la fila.
 */

export interface DeviceCodeRow {
  id: string;
  organizationId: string;
  codeHash: string;
  requestedAt: Date;
  expiresAt: Date;
  approvedAt: Date | null;
  gatewayId: string | null;
  channelId: string | null;
  consumedAt: Date | null;
}

export interface PendingDeviceCodeRow {
  id: string;
  requestedAt: Date;
  expiresAt: Date;
}

const deviceCodeColumns = {
  id: schema.gatewayDeviceCodes.id,
  organizationId: schema.gatewayDeviceCodes.organizationId,
  codeHash: schema.gatewayDeviceCodes.codeHash,
  requestedAt: schema.gatewayDeviceCodes.requestedAt,
  expiresAt: schema.gatewayDeviceCodes.expiresAt,
  approvedAt: schema.gatewayDeviceCodes.approvedAt,
  gatewayId: schema.gatewayDeviceCodes.gatewayId,
  channelId: schema.gatewayDeviceCodes.channelId,
  consumedAt: schema.gatewayDeviceCodes.consumedAt,
};

export class DeviceCodeRepository {
  constructor(private readonly db: Db) {}

  /**
   * Inserta un código pendiente si la organización tiene menos de `maxPending` códigos pendientes y no
   * caducados. Devuelve "full" sin insertar si ya hay demasiados (límite contra el llenado de la tabla).
   */
  async insertIfCapacity(input: {
    organizationId: string;
    id: string;
    codeHash: string;
    requestedAt: Date;
    expiresAt: Date;
    maxPending: number;
  }): Promise<"created" | "full"> {
    return withTenant(this.db, input.organizationId, async (tx) => {
      const [pending] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(schema.gatewayDeviceCodes)
        .where(
          and(
            eq(schema.gatewayDeviceCodes.organizationId, input.organizationId),
            isNull(schema.gatewayDeviceCodes.approvedAt),
            gt(schema.gatewayDeviceCodes.expiresAt, input.requestedAt),
          ),
        );
      if ((pending?.total ?? 0) >= input.maxPending) return "full";
      await tx.insert(schema.gatewayDeviceCodes).values({
        id: input.id,
        organizationId: input.organizationId,
        codeHash: input.codeHash,
        requestedAt: input.requestedAt,
        expiresAt: input.expiresAt,
      });
      return "created";
    });
  }

  /** Códigos pendientes (no aprobados) y no caducados de la organización, del más antiguo al más nuevo. */
  async listPending(organizationId: string, now: Date): Promise<PendingDeviceCodeRow[]> {
    return withTenant(this.db, organizationId, (tx) =>
      tx
        .select({
          id: schema.gatewayDeviceCodes.id,
          requestedAt: schema.gatewayDeviceCodes.requestedAt,
          expiresAt: schema.gatewayDeviceCodes.expiresAt,
        })
        .from(schema.gatewayDeviceCodes)
        .where(
          and(
            eq(schema.gatewayDeviceCodes.organizationId, organizationId),
            isNull(schema.gatewayDeviceCodes.approvedAt),
            gt(schema.gatewayDeviceCodes.expiresAt, now),
          ),
        )
        .orderBy(asc(schema.gatewayDeviceCodes.requestedAt)),
    );
  }

  /** Busca un código por su hash dentro de la organización. Null si no existe. */
  async findByHash(organizationId: string, codeHash: string): Promise<DeviceCodeRow | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select(deviceCodeColumns)
        .from(schema.gatewayDeviceCodes)
        .where(and(eq(schema.gatewayDeviceCodes.organizationId, organizationId), eq(schema.gatewayDeviceCodes.codeHash, codeHash)))
        .limit(1);
      return row ?? null;
    });
  }

  /**
   * Aprueba un código pendiente y no caducado. Devuelve false si ya estaba aprobado o caducó (otra petición
   * ganó la carrera o el código venció mientras el operador lo escribía).
   */
  async markApproved(
    organizationId: string,
    id: string,
    input: { gatewayId: string; channelId: string; membershipId: string | null; now: Date },
  ): Promise<boolean> {
    return withTenant(this.db, organizationId, async (tx) => {
      const updated = await tx
        .update(schema.gatewayDeviceCodes)
        .set({
          approvedAt: input.now,
          approvedByMembershipId: input.membershipId,
          gatewayId: input.gatewayId,
          channelId: input.channelId,
        })
        .where(
          and(
            eq(schema.gatewayDeviceCodes.id, id),
            eq(schema.gatewayDeviceCodes.organizationId, organizationId),
            isNull(schema.gatewayDeviceCodes.approvedAt),
            gt(schema.gatewayDeviceCodes.expiresAt, input.now),
          ),
        )
        .returning({ id: schema.gatewayDeviceCodes.id });
      return updated.length === 1;
    });
  }

  /**
   * Marca como recogida la credencial de un código aprobado. Solo tiene efecto una vez: devuelve false si ya
   * se recogió. Debe llamarse después de leer el secreto, para no perderlo si la lectura falla.
   */
  async markConsumed(organizationId: string, id: string, now: Date): Promise<boolean> {
    return withTenant(this.db, organizationId, async (tx) => {
      const updated = await tx
        .update(schema.gatewayDeviceCodes)
        .set({ consumedAt: now })
        .where(
          and(
            eq(schema.gatewayDeviceCodes.id, id),
            eq(schema.gatewayDeviceCodes.organizationId, organizationId),
            isNotNull(schema.gatewayDeviceCodes.approvedAt),
            isNull(schema.gatewayDeviceCodes.consumedAt),
          ),
        )
        .returning({ id: schema.gatewayDeviceCodes.id });
      return updated.length === 1;
    });
  }
}
