import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { IdGenerator } from "@agency/core";
import { type Db, withTenant } from "./connection";
import * as schema from "./schema";
import { auditEntry, insertAuditInTx } from "./instance-repo";

/*
 * Personas de la instancia (D-02): listado, alta de operadores y restablecimiento de contraseña.
 * Implementa el puerto PeopleDirectory de @agency/core de forma estructural (los nombres y formas son
 * los del puerto; no se importa @agency/core aquí para no añadir una dependencia circular).
 *
 * Identidad (user, account, session) con la conexión de servicio, sin RLS (ver migración 0003).
 * Membresías con withTenant, así que RLS se aplica.
 */

/** Rol de membresía de un operador. Mismo valor que OPERATOR_MEMBERSHIP_ROLE en @agency/core. */
const OPERATOR_ROLE = "agent" as const;

export interface PersonRow {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: string;
  status: string;
  mustChangePassword: boolean;
}

export class PeopleRepository {
  /** Sin `ids`, UUID aleatorios (producción). Un replay inyecta un generador determinista. */
  constructor(
    private readonly db: Db,
    private readonly ids: IdGenerator = { next: () => randomUUID() },
  ) {}

  async listMembers(organizationId: string): Promise<PersonRow[]> {
    const memberships = await withTenant(this.db, organizationId, (tx) =>
      tx
        .select({
          membershipId: schema.memberships.id,
          userId: schema.memberships.userId,
          role: schema.memberships.role,
          status: schema.memberships.status,
        })
        .from(schema.memberships)
        .where(eq(schema.memberships.organizationId, organizationId))
        .orderBy(asc(schema.memberships.id)),
    );
    if (memberships.length === 0) return [];
    const users = await this.usersById(memberships.map((m) => m.userId));
    return memberships.flatMap((m) => {
      const user = users.get(m.userId);
      return user ? [{ ...m, ...user }] : [];
    });
  }

  async findMember(organizationId: string, membershipId: string): Promise<PersonRow | null> {
    const [membership] = await withTenant(this.db, organizationId, (tx) =>
      tx
        .select({
          membershipId: schema.memberships.id,
          userId: schema.memberships.userId,
          role: schema.memberships.role,
          status: schema.memberships.status,
        })
        .from(schema.memberships)
        .where(and(eq(schema.memberships.id, membershipId), eq(schema.memberships.organizationId, organizationId))),
    );
    if (!membership) return null;
    const user = (await this.usersById([membership.userId])).get(membership.userId);
    return user ? { ...membership, ...user } : null;
  }

  /**
   * Usuario con la marca de contraseña temporal, credencial y membresía operador, en una transacción.
   * Null si el correo ya existe (cualquier usuario, sea o no miembro).
   */
  async createOperator(input: {
    organizationId: string;
    name: string;
    email: string;
    passwordHash: string;
    actorMembershipId: string;
  }): Promise<{ userId: string; membershipId: string } | null> {
    const userId = this.ids.next();
    const membershipId = this.ids.next();
    return this.db.transaction(async (tx) => {
      const existing = await tx.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, input.email));
      if (existing.length > 0) return null;
      await tx.insert(schema.user).values({ id: userId, name: input.name, email: input.email, mustChangePassword: true });
      await tx.insert(schema.account).values({
        id: this.ids.next(),
        accountId: userId,
        providerId: "credential",
        userId,
        password: input.passwordHash,
      });
      await withTenant(tx as unknown as Db, input.organizationId, async (t) => {
        await t.insert(schema.memberships).values({
          id: membershipId,
          organizationId: input.organizationId,
          userId,
          role: OPERATOR_ROLE,
          status: "active",
        });
        // Auditoría sin correo ni nombre: solo ids y el rol concedido.
        await insertAuditInTx(
          t,
          auditEntry({
            organizationId: input.organizationId,
            membershipId: input.actorMembershipId,
            action: "operator.invited",
            entityType: "membership",
            entityId: membershipId,
            after: { role: OPERATOR_ROLE },
          }),
        );
      });
      return { userId, membershipId };
    });
  }

  /** Sustituye la credencial, marca el cambio obligatorio y revoca las sesiones abiertas del usuario. */
  async resetPassword(input: {
    organizationId: string;
    membershipId: string;
    userId: string;
    passwordHash: string;
    actorMembershipId: string;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(schema.account)
        .set({ password: input.passwordHash, updatedAt: new Date() })
        .where(and(eq(schema.account.userId, input.userId), eq(schema.account.providerId, "credential")));
      await tx
        .update(schema.user)
        .set({ mustChangePassword: true, updatedAt: new Date() })
        .where(eq(schema.user.id, input.userId));
      await tx.delete(schema.session).where(eq(schema.session.userId, input.userId));
      await withTenant(tx as unknown as Db, input.organizationId, (t) =>
        insertAuditInTx(
          t,
          auditEntry({
            organizationId: input.organizationId,
            membershipId: input.actorMembershipId,
            action: "operator.password_reset",
            entityType: "membership",
            entityId: input.membershipId,
          }),
        ),
      );
    });
  }

  /** Credencial (hash) y marca de cambio obligatorio de un usuario. Null si el usuario no existe. */
  async credentialOf(userId: string): Promise<{ passwordHash: string | null; mustChangePassword: boolean } | null> {
    const [user] = await this.db
      .select({ mustChangePassword: schema.user.mustChangePassword })
      .from(schema.user)
      .where(eq(schema.user.id, userId));
    if (!user) return null;
    const [account] = await this.db
      .select({ password: schema.account.password })
      .from(schema.account)
      .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, "credential")));
    return { passwordHash: account?.password ?? null, mustChangePassword: user.mustChangePassword };
  }

  /** Sustituye la credencial y borra la marca de cambio obligatorio, en una transacción. */
  async completePasswordChange(userId: string, passwordHash: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(schema.account)
        .set({ password: passwordHash, updatedAt: new Date() })
        .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, "credential")));
      await tx.update(schema.user).set({ mustChangePassword: false, updatedAt: new Date() }).where(eq(schema.user.id, userId));
    });
  }

  private async usersById(userIds: string[]) {
    const rows = await this.db
      .select({
        id: schema.user.id,
        name: schema.user.name,
        email: schema.user.email,
        mustChangePassword: schema.user.mustChangePassword,
      })
      .from(schema.user)
      .where(inArray(schema.user.id, userIds));
    return new Map(
      rows.map((r) => [r.id, { userId: r.id, name: r.name, email: r.email, mustChangePassword: r.mustChangePassword }]),
    );
  }
}

/**
 * ¿Tiene el usuario una contraseña temporal pendiente? Lo lee el puente de sesión de Better Auth en cada
 * petición con cookie. Usuario inexistente: false (la sesión ya la rechaza Better Auth).
 */
export async function mustChangePasswordFor(db: Pick<Db, "select">, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ mustChangePassword: schema.user.mustChangePassword })
    .from(schema.user)
    .where(eq(schema.user.id, userId));
  return row?.mustChangePassword ?? false;
}
