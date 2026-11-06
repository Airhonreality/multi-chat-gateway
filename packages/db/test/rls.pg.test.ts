import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { withTenant } from "../src/connection";
import * as schema from "../src/schema";
import { createConversation, type ConversationFixture } from "./helpers";
import { createPgTestDatabase, describePg, type PgTestDatabase } from "./pg-helpers";

/*
 * RLS contra Postgres real (docs/decisions/e5-base-de-datos.md, §2). Tres actores:
 *  - app_user (rol de aplicación, sin BYPASSRLS): solo ve su organización.
 *  - dueño de las tablas (sin superusuario, con FORCE): también está sujeto a RLS.
 *  - conexión de servicio (superusuario): salta RLS; solo para migraciones y procesos de sistema.
 */

/** Mensajes de toda la cadena de causas (Drizzle envuelve el error de Postgres). */
function errorChain(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  while (current instanceof Error) {
    parts.push(current.message);
    current = (current as Error & { cause?: unknown }).cause;
  }
  return parts.join(" | ");
}

describePg("RLS con Postgres real", () => {
  let pgt: PgTestDatabase;
  let a: ConversationFixture;
  let b: ConversationFixture;

  beforeAll(async () => {
    pgt = await createPgTestDatabase();
    a = await createConversation(pgt.client);
    b = await createConversation(pgt.client);
  }, 120_000);

  afterAll(async () => {
    await pgt.dispose();
  });

  it("el rol app_user no es superusuario ni tiene BYPASSRLS", async () => {
    const rows = await pgt.client.db.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = 'app_user'`,
    );
    const role = Array.isArray(rows) ? rows[0] : rows.rows[0];
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("con contexto de la organización A, app_user no ve filas de la organización B", async () => {
    const seen = await withTenant(pgt.client.db, a.orgId, (tx) => tx.select().from(schema.conversations));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((row) => row.organizationId === a.orgId)).toBe(true);
    expect(seen.some((row) => row.id === b.conversationId)).toBe(false);

    const direct = await withTenant(pgt.client.db, a.orgId, (tx) =>
      tx.select().from(schema.conversations).where(eq(schema.conversations.id, b.conversationId)),
    );
    expect(direct).toHaveLength(0);
  });

  it("sin contexto de organización, app_user no ve ninguna fila", async () => {
    const rows = await pgt.client.db.transaction(async (tx) => {
      await tx.execute(sql.raw("set local role app_user"));
      return tx.select().from(schema.conversations);
    });
    expect(rows).toHaveLength(0);
  });

  it("app_user no puede insertar una fila de otra organización (WITH CHECK)", async () => {
    const error = await withTenant(pgt.client.db, a.orgId, (tx) =>
      tx.insert(schema.conversations).values({
        organizationId: b.orgId,
        channelId: b.channelId,
        contactId: b.contactId,
        identityId: randomUUID(),
      }),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).not.toBeNull();
    expect(errorChain(error)).toMatch(/row-level security/);
  });

  it("el dueño de las tablas, sin superusuario, también queda sujeto a RLS (FORCE)", async () => {
    const owner = "agency_owner_test";
    await pgt.client.db.execute(sql.raw(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = '${owner}') then
          create role ${owner} nologin nosuperuser nobypassrls;
        end if;
      end $$`));
    await pgt.client.db.execute(sql.raw(`
      do $$ declare r record; begin
        for r in select tablename from pg_tables where schemaname = 'public' loop
          execute format('alter table %I owner to ${owner}', r.tablename);
        end loop;
      end $$`));

    const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof pgt.client.db.transaction>[0]>[0]) => Promise<T>) =>
      pgt.client.db.transaction(async (tx) => {
        await tx.execute(sql.raw(`set local role ${owner}`));
        return fn(tx);
      });

    const noContext = await asOwner((tx) => tx.select().from(schema.conversations));
    expect(noContext).toHaveLength(0);

    const withA = await asOwner(async (tx) => {
      await tx.execute(sql`select set_config('app.organization_id', ${a.orgId}, true)`);
      return tx.select().from(schema.conversations);
    });
    expect(withA.length).toBeGreaterThan(0);
    expect(withA.every((row) => row.organizationId === a.orgId)).toBe(true);
  });

  it("todas las tablas con organization_id tienen RLS forzado (guardia de la base real)", async () => {
    const res = await pgt.client.db.execute<{ relname: string }>(sql`
      select c.relname from pg_class c
      join pg_attribute att on att.attrelid = c.oid and att.attname = 'organization_id' and not att.attisdropped
      where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace and not c.relforcerowsecurity
    `);
    const rows = Array.isArray(res) ? res : res.rows;
    expect(rows).toEqual([]);
  });
});
