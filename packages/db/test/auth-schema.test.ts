import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { type DbClient } from "../src/connection";
import { findActiveMembershipsForUser } from "../src/auth-membership";
import * as schema from "../src/schema";
import { migrateDatabase } from "../src/migrate";
import { openDatabase } from "../src/connection";

/*
 * E12 · hallazgo B: tablas de Better Auth y lectura de membresías para la sesión.
 * Se prueba sobre PGlite con todas las migraciones aplicadas desde cero.
 */

describe("E12: esquema de Better Auth y membresías", () => {
  let client: DbClient;

  beforeEach(async () => {
    client = await openDatabase();
    await migrateDatabase(client.db);
  });

  afterEach(async () => {
    await client.close();
  });

  /** Drizzle envuelve el error de Postgres: la causa original está en `cause`. */
  async function expectPermissionDenied(fn: () => Promise<unknown>): Promise<void> {
    const err = await fn().then(
      () => null,
      (e: unknown) => e as { message?: string; cause?: { message?: string } },
    );
    expect(err, "la consulta debía fallar").not.toBeNull();
    expect(`${err?.message} ${err?.cause?.message}`).toMatch(/permission denied/);
  }

  async function createUser(email: string) {
    const id = randomUUID();
    await client.db.insert(schema.user).values({ id, name: "Persona de prueba", email });
    return id;
  }

  async function createOrg(name: string) {
    const [org] = await client.db
      .insert(schema.organizations)
      .values({ name, timezone: "Europe/Madrid" })
      .returning({ id: schema.organizations.id });
    return org!.id;
  }

  it("crea usuario, cuenta y sesión, y la sesión se lee con su usuario", async () => {
    const userId = await createUser("ana@example.com");
    await client.db.insert(schema.account).values({
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: "hash-de-prueba",
    });
    const token = `token-${randomUUID()}`;
    await client.db.insert(schema.session).values({
      id: randomUUID(),
      token,
      userId,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const rows = await client.db
      .select({ email: schema.user.email, token: schema.session.token, expiresAt: schema.session.expiresAt })
      .from(schema.session)
      .innerJoin(schema.user, eq(schema.user.id, schema.session.userId))
      .where(eq(schema.session.token, token));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.email).toBe("ana@example.com");
    expect(rows[0]?.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("el correo es único y la sesión se borra con su usuario", async () => {
    const userId = await createUser("unico@example.com");
    await expect(createUser("unico@example.com")).rejects.toThrow();
    await client.db.insert(schema.session).values({
      id: randomUUID(),
      token: `t-${randomUUID()}`,
      userId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await client.db.delete(schema.user).where(eq(schema.user.id, userId));
    const left = await client.db.select().from(schema.session).where(eq(schema.session.userId, userId));
    expect(left).toHaveLength(0);
  });

  it("las tablas de identidad no tienen organization_id ni RLS (documentado en auth-schema.ts)", async () => {
    const res = await client.db.execute<{ relname: string; rls: boolean; org_col: number }>(sql`
      select c.relname, c.relrowsecurity as rls,
             (select count(*)::int from pg_attribute a
               where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped) as org_col
        from pg_class c
       where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace
         and c.relname in ('user', 'session', 'account', 'verification')
       order by c.relname`);
    expect(res.rows.map((r) => r.relname)).toEqual(["account", "session", "user", "verification"]);
    for (const row of res.rows) {
      expect(row.org_col, row.relname).toBe(0);
      expect(row.rls, row.relname).toBe(false);
    }
  });

  it("el rol de aplicación no puede leer credenciales ni sesiones", async () => {
    await createUser("sin-acceso@example.com");
    await expectPermissionDenied(() =>
      client.db.transaction(async (tx) => {
        await tx.execute(sql.raw("set local role app_user"));
        await tx.execute(sql`select token from session`)
      }),
    );
    await expectPermissionDenied(() =>
      client.db.transaction(async (tx) => {
        await tx.execute(sql.raw("set local role app_user"));
        await tx.execute(sql`select password from account`)
      }),
    );
  });

  it("app_user no puede ejecutar la búsqueda de membresías (solo la conexión de servicio)", async () => {
    await expectPermissionDenied(() =>
      client.db.transaction(async (tx) => {
        await tx.execute(sql.raw("set local role app_user"));
        await tx.execute(sql`select * from app_membership_for_user('x')`)
      }),
    );
  });

  describe("membresías activas por usuario", () => {
    it("devuelve la membresía activa con su organización y rol de base", async () => {
      const userId = await createUser("owner@example.com");
      const orgId = await createOrg("Carpintería de prueba");
      const [m] = await client.db
        .insert(schema.memberships)
        .values({ organizationId: orgId, userId, role: "owner", status: "active" })
        .returning({ id: schema.memberships.id });

      expect(await findActiveMembershipsForUser(client.db, userId)).toEqual([
        { membershipId: m!.id, organizationId: orgId, role: "owner" },
      ]);
    });

    it("usuario sin membresía: lista vacía (no accede a ninguna organización)", async () => {
      const userId = await createUser("sin-membresia@example.com");
      expect(await findActiveMembershipsForUser(client.db, userId)).toEqual([]);
    });

    it("membresías invitadas o deshabilitadas no cuentan", async () => {
      const userId = await createUser("inactivo@example.com");
      const orgA = await createOrg("Org A");
      const orgB = await createOrg("Org B");
      await client.db.insert(schema.memberships).values([
        { organizationId: orgA, userId, role: "agent", status: "invited" },
        { organizationId: orgB, userId, role: "agent", status: "disabled" },
      ]);
      expect(await findActiveMembershipsForUser(client.db, userId)).toEqual([]);
    });

    it("un identificador de usuario que no existe no devuelve filas", async () => {
      expect(await findActiveMembershipsForUser(client.db, "no-es-un-uuid")).toEqual([]);
    });

    it("la membresía se resuelve por usuario y no filtra membresías de otros usuarios", async () => {
      const ana = await createUser("ana2@example.com");
      const luis = await createUser("luis@example.com");
      const orgId = await createOrg("Fundación de prueba");
      await client.db.insert(schema.memberships).values([
        { organizationId: orgId, userId: ana, role: "agent", status: "active" },
        { organizationId: orgId, userId: luis, role: "viewer", status: "active" },
      ]);
      const rows = await findActiveMembershipsForUser(client.db, luis);
      expect(rows.map((r) => r.role)).toEqual(["viewer"]);
    });
  });
});
