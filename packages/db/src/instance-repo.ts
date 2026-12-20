import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { IdGenerator } from "@agency/core";
import { type Db, type Tx, withTenant } from "./connection";
import * as schema from "./schema";

/*
 * Administración de la instancia (docs/06, sección 3): estado de instalación, datos de la instancia,
 * propietario, canales y perfiles de IA. Son tablas de sistema (`installation`, `app_settings`) sin
 * RLS, y tablas de negocio que van en `withTenant`.
 */

export type InstallationStatus = "pending" | "owner_created" | "completed";

export class InstallationStateError extends Error {
  constructor(
    readonly code: "ALREADY_OWNED" | "NOT_OWNED_YET" | "ALREADY_COMPLETED",
    message: string,
  ) {
    super(message);
    this.name = "InstallationStateError";
  }
}

export interface AuditEntryInput {
  organizationId: string;
  membershipId: string | null;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
}

/** Entrada de auditoría sin valores de secretos: quien lo hizo y qué cambió (nombres, huellas, ids). */
export function auditEntry(input: AuditEntryInput) {
  return {
    organizationId: input.organizationId,
    actorType: input.membershipId ? ("user" as const) : ("system" as const),
    actorId: input.membershipId ?? "setup",
    action: input.action,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    before: input.before ?? null,
    after: input.after ?? null,
  };
}

/** Inserta auditoría dentro de una transacción que ya tiene el contexto de organización. */
export async function insertAuditInTx(tx: Tx, entry: ReturnType<typeof auditEntry>): Promise<void> {
  await tx.insert(schema.auditLog).values(entry);
}

export interface OwnerInput {
  organizationName: string;
  timezone: string;
  email: string;
  name: string;
  /**
   * Hash de contraseña en el formato de Better Auth (lo calcula el llamador). Null: la cuenta queda sin
   * contraseña y se fija después (scripts/launcher/cuentas.sh contrasena).
   */
  passwordHash: string | null;
  /** Id de la organización. Por defecto, uno nuevo. Lo usa el alta de desarrollo, que debe coincidir con la identidad del gateway. */
  organizationId?: string;
}

export interface OwnerResult {
  organizationId: string;
  membershipId: string;
  userId: string;
}

export interface ChannelRow {
  id: string;
  organizationId: string;
  provider: string;
  displayName: string;
  externalAccountId: string;
  status: string;
  createdAt: Date;
}

export interface ChannelHealthRow {
  id: string;
  kind: string;
  detail: unknown;
  occurredAt: Date;
}

/** Clave de `app_settings` con el propietario (organización y membresía). */
export const OWNER_CONTEXT_KEY = "owner.context";

export class InstanceRepository {
  /** Sin `ids`, UUID aleatorios (producción). Un replay inyecta un generador determinista. */
  constructor(
    private readonly db: Db,
    private readonly ids: IdGenerator = { next: () => randomUUID() },
  ) {}

  /** Crea la fila singleton de `installation` si falta. Idempotente. */
  async ensureInstallation(schemaVersion: number): Promise<void> {
    await this.db
      .insert(schema.installation)
      .values({ id: 1, status: "pending", schemaVersion })
      .onConflictDoNothing();
  }

  async getInstallation(): Promise<{ status: InstallationStatus; completedAt: Date | null } | null> {
    const [row] = await this.db
      .select({ status: schema.installation.status, completedAt: schema.installation.completedAt })
      .from(schema.installation)
      .where(eq(schema.installation.id, 1));
    return row ?? null;
  }

  /**
   * Paso 3: crea la organización (con el nombre provisional), el usuario con su credencial y la
   * membresía `owner`, y pasa la instalación a `owner_created`. Una sola transacción; si ya hay
   * propietario, lanza ALREADY_OWNED y no escribe nada.
   */
  async createOwner(input: OwnerInput): Promise<OwnerResult> {
    const organizationId = input.organizationId ?? this.ids.next();
    const userId = this.ids.next();
    return this.db.transaction(async (tx) => {
      const moved = await tx
        .update(schema.installation)
        .set({ status: "owner_created", updatedAt: sql`now()` })
        .where(and(eq(schema.installation.id, 1), eq(schema.installation.status, "pending")))
        .returning({ id: schema.installation.id });
      if (moved.length === 0) {
        throw new InstallationStateError("ALREADY_OWNED", "La instalación ya tiene propietario");
      }
      // Identidad global: sin RLS y sin privilegios para app_user (ver migración 0003).
      await tx.insert(schema.user).values({ id: userId, name: input.name, email: input.email });
      await tx.insert(schema.account).values({
        id: this.ids.next(),
        accountId: userId,
        providerId: "credential",
        userId,
        password: input.passwordHash,
      });
      const membershipId = this.ids.next();
      // Contexto del propietario en un ajuste global (sin RLS): los pasos siguientes del asistente
      // no necesitan leer `memberships` antes de tener contexto de organización.
      await tx.insert(schema.appSettings).values({ key: OWNER_CONTEXT_KEY, value: { organizationId, membershipId } });
      await withTenant(tx as unknown as Db, organizationId, async (t) => {
        await t.insert(schema.organizations).values({
          id: organizationId,
          name: input.organizationName,
          timezone: input.timezone,
        });
        await t.insert(schema.memberships).values({ id: membershipId, organizationId, userId, role: "owner", status: "active" });
        await insertAuditInTx(t, auditEntry({ organizationId, membershipId: null, action: "setup.owner_created", entityType: "membership", entityId: membershipId }));
      });
      return { organizationId, membershipId, userId };
    });
  }

  /** Organización y membresía del propietario creado en el paso 3, o null si aún no existe. */
  async ownerContext(): Promise<{ organizationId: string; membershipId: string } | null> {
    return this.getSetting<{ organizationId: string; membershipId: string }>(OWNER_CONTEXT_KEY);
  }

  async getSetting<T = unknown>(key: string): Promise<T | null> {
    const [row] = await this.db.select().from(schema.appSettings).where(eq(schema.appSettings.key, key));
    return row ? (row.value as T) : null;
  }

  async setSetting(key: string, value: unknown, membershipId: string | null): Promise<void> {
    await this.db
      .insert(schema.appSettings)
      .values({ key, value: value as object, updatedByMembershipId: membershipId, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: schema.appSettings.key,
        set: { value: value as object, updatedByMembershipId: membershipId, updatedAt: new Date() },
      });
  }

  async updateOrganization(
    organizationId: string,
    values: { name: string; timezone: string },
    membershipId: string | null,
  ): Promise<void> {
    await withTenant(this.db, organizationId, async (tx) => {
      await tx
        .update(schema.organizations)
        .set({ name: values.name, timezone: values.timezone, updatedAt: sql`now()` })
        .where(eq(schema.organizations.id, organizationId));
      await insertAuditInTx(tx, auditEntry({ organizationId, membershipId, action: "instance.updated", entityType: "organization", entityId: organizationId, after: values }));
    });
  }

  async getOrganization(organizationId: string): Promise<{ id: string; name: string; timezone: string } | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select({ id: schema.organizations.id, name: schema.organizations.name, timezone: schema.organizations.timezone })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, organizationId));
      return row ?? null;
    });
  }

  /** Paso 7: pasa la instalación a `completed`. Solo desde `owner_created`. */
  async completeInstallation(organizationId: string, membershipId: string | null): Promise<void> {
    await this.db.transaction(async (tx) => {
      const done = await tx
        .update(schema.installation)
        .set({ status: "completed", completedAt: sql`now()`, updatedAt: sql`now()` })
        .where(and(eq(schema.installation.id, 1), eq(schema.installation.status, "owner_created")))
        .returning({ id: schema.installation.id });
      if (done.length === 0) {
        throw new InstallationStateError("ALREADY_COMPLETED", "La instalación no está en owner_created");
      }
      await withTenant(tx as unknown as Db, organizationId, (t) =>
        insertAuditInTx(t, auditEntry({ organizationId, membershipId, action: "setup.completed", entityType: "installation" })),
      );
    });
  }

  async channelsOf(organizationId: string): Promise<ChannelRow[]> {
    return withTenant(this.db, organizationId, (tx) =>
      tx
        .select({
          id: schema.channels.id,
          organizationId: schema.channels.organizationId,
          provider: schema.channels.provider,
          displayName: schema.channels.displayName,
          externalAccountId: schema.channels.externalAccountId,
          status: schema.channels.status,
          createdAt: schema.channels.createdAt,
        })
        .from(schema.channels)
        .where(eq(schema.channels.organizationId, organizationId))
        .orderBy(asc(schema.channels.createdAt)),
    );
  }

  async createChannel(
    input: { organizationId: string; provider: "cloud-api" | "baileys-gateway"; displayName: string; externalAccountId: string; capabilities: object; status: "active" | "connecting" },
    membershipId: string | null,
  ): Promise<string> {
    return withTenant(this.db, input.organizationId, async (tx) => {
      const [row] = await tx
        .insert(schema.channels)
        .values({
          organizationId: input.organizationId,
          provider: input.provider,
          displayName: input.displayName,
          externalAccountId: input.externalAccountId,
          status: input.status,
          capabilities: input.capabilities,
        })
        .returning({ id: schema.channels.id });
      if (!row) throw new Error("channels: insert sin fila");
      await insertAuditInTx(tx, auditEntry({ organizationId: input.organizationId, membershipId, action: "channel.created", entityType: "channel", entityId: row.id, after: { provider: input.provider, displayName: input.displayName, status: input.status } }));
      return row.id;
    });
  }

  async findChannel(organizationId: string, channelId: string): Promise<ChannelRow | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select({
          id: schema.channels.id,
          organizationId: schema.channels.organizationId,
          provider: schema.channels.provider,
          displayName: schema.channels.displayName,
          externalAccountId: schema.channels.externalAccountId,
          status: schema.channels.status,
          createdAt: schema.channels.createdAt,
        })
        .from(schema.channels)
        .where(and(eq(schema.channels.id, channelId), eq(schema.channels.organizationId, organizationId)));
      return row ?? null;
    });
  }

  async setChannelStatus(organizationId: string, channelId: string, status: string): Promise<void> {
    await withTenant(this.db, organizationId, (tx) =>
      tx
        .update(schema.channels)
        .set({ status: status as (typeof schema.channels.$inferInsert)["status"], updatedAt: sql`now()` })
        .where(and(eq(schema.channels.id, channelId), eq(schema.channels.organizationId, organizationId))),
    );
  }

  /** Evento de salud o de credenciales. `detail` nunca contiene valores de secretos. */
  async addChannelHealthEvent(
    organizationId: string,
    channelId: string,
    kind: string,
    detail: Record<string, unknown>,
    membershipId: string | null,
  ): Promise<void> {
    await withTenant(this.db, organizationId, async (tx) => {
      await tx.insert(schema.channelHealthEvents).values({ channelId, kind, detail });
      await insertAuditInTx(tx, auditEntry({ organizationId, membershipId, action: `channel.${kind}`, entityType: "channel", entityId: channelId, after: detail }));
    });
  }

  async channelHealthEvents(organizationId: string, channelId: string, limit = 10): Promise<ChannelHealthRow[]> {
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select({
          id: schema.channelHealthEvents.id,
          kind: schema.channelHealthEvents.kind,
          detail: schema.channelHealthEvents.detail,
          occurredAt: schema.channelHealthEvents.occurredAt,
        })
        .from(schema.channelHealthEvents)
        .innerJoin(schema.channels, eq(schema.channels.id, schema.channelHealthEvents.channelId))
        .where(and(eq(schema.channelHealthEvents.channelId, channelId), eq(schema.channels.organizationId, organizationId)))
        .orderBy(desc(schema.channelHealthEvents.occurredAt))
        .limit(limit);
      return rows;
    });
  }

  /** Versión más reciente de cada rol de perfil de modelo. */
  async latestAiProfiles(organizationId: string): Promise<Array<{ role: string; version: number; provider: string; model: string }>> {
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select({
          role: schema.aiModelProfiles.role,
          version: schema.aiModelProfiles.version,
          provider: schema.aiModelProfiles.provider,
          model: schema.aiModelProfiles.model,
        })
        .from(schema.aiModelProfiles)
        .where(eq(schema.aiModelProfiles.organizationId, organizationId))
        .orderBy(desc(schema.aiModelProfiles.version));
      const seen = new Map<string, (typeof rows)[number]>();
      for (const row of rows) if (!seen.has(row.role)) seen.set(row.role, row);
      return [...seen.values()];
    });
  }

  /** Guarda un perfil nuevo (una versión más por rol). */
  async addAiProfiles(
    organizationId: string,
    profiles: Array<{ role: string; provider: string; model: string }>,
    membershipId: string | null,
  ): Promise<void> {
    await withTenant(this.db, organizationId, async (tx) => {
      for (const profile of profiles) {
        const [last] = await tx
          .select({ version: schema.aiModelProfiles.version })
          .from(schema.aiModelProfiles)
          .where(and(eq(schema.aiModelProfiles.organizationId, organizationId), eq(schema.aiModelProfiles.role, profile.role)))
          .orderBy(desc(schema.aiModelProfiles.version))
          .limit(1);
        await tx.insert(schema.aiModelProfiles).values({
          organizationId,
          role: profile.role,
          version: (last?.version ?? 0) + 1,
          provider: profile.provider,
          model: profile.model,
          params: {},
        });
      }
      await insertAuditInTx(tx, auditEntry({ organizationId, membershipId, action: "ai.profile_changed", entityType: "ai_model_profile", after: { roles: profiles.map((p) => p.role), models: profiles.map((p) => p.model) } }));
    });
  }
}
