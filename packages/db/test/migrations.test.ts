import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { type DbClient, openDatabase } from "../src/connection";
import { migrateDatabase } from "../src/migrate";

/** Número de migraciones del journal: no se escribe a mano, así añadir una no rompe esta prueba. */
const MIGRATION_COUNT = (JSON.parse(readFileSync(path.join(__dirname, "..", "drizzle", "meta", "_journal.json"), "utf8")) as { entries: unknown[] }).entries.length;

describe("E5: migraciones sobre PGlite desde cero", () => {
  let client: DbClient;

  beforeEach(async () => {
    client = await openDatabase();
  });

  afterEach(async () => {
    await client.close();
  });

  it("aplica todas las migraciones en una base vacía", async () => {
    await migrateDatabase(client);
    const applied = await client.db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`,
    );
    expect(applied.rows[0]?.count).toBe(MIGRATION_COUNT);
  });

  it("es idempotente: aplicar de nuevo no falla ni duplica", async () => {
    await migrateDatabase(client);
    await migrateDatabase(client);
    const applied = await client.db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`,
    );
    expect(applied.rows[0]?.count).toBe(MIGRATION_COUNT);
  });

  it("crea las tablas del esquema", async () => {
    await migrateDatabase(client);
    const res = await client.db.execute<{ count: number }>(sql`
      select count(*)::int as count from information_schema.tables
       where table_schema = 'public' and table_type = 'BASE TABLE'`);
    // 51 tablas: 43 previas + history_import_progress (0009) + 6 del motor de agentes (0011) + gateway_device_codes (0012).
    expect(res.rows[0]?.count).toBe(51);
  });

  it("el rol de aplicación no es superusuario ni tiene BYPASSRLS", async () => {
    await migrateDatabase(client);
    const res = await client.db.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = 'app_user'`,
    );
    expect(res.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("toda tabla con organization_id tiene RLS activo y forzado", async () => {
    await migrateDatabase(client);
    // Guarda contra tablas nuevas sin política: falla si alguna tabla con organization_id no tiene RLS.
    const res = await client.db.execute<{ relname: string }>(sql`
      select c.relname
        from pg_class c
        join pg_attribute a on a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped
       where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace
         and not (c.relrowsecurity and c.relforcerowsecurity)`);
    expect(res.rows.map((r) => r.relname)).toEqual([]);
  });
});
