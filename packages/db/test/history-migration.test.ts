import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { openDatabase } from "../src/connection";
import { migrateDatabase } from "../src/migrate";

/*
 * Migración 0007 sobre datos existentes: las filas de messages reciben channel_id desde su
 * conversación y la aplicación no falla. Se aplica el historial hasta 0006, se insertan filas
 * con el esquema anterior y después se completan las migraciones.
 */
const DRIZZLE = path.resolve(__dirname, "..", "drizzle");

describe("migración de historial sobre datos existentes", () => {
  it("rellena messages.channel_id desde la conversación y conserva las filas", async () => {
    const journal = JSON.parse(readFileSync(path.join(DRIZZLE, "meta", "_journal.json"), "utf8")) as {
      entries: { tag: string }[];
    };
    const upTo0006 = journal.entries.filter((e) => e.tag < "0007_");
    const dir = mkdtempSync(path.join(tmpdir(), "agency-mig-hist-"));
    mkdirSync(path.join(dir, "meta"));
    for (const e of upTo0006) copyFileSync(path.join(DRIZZLE, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
    writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: upTo0006 }));

    const client = await openDatabase();
    try {
      await migrateDatabase(client, { migrationsFolder: dir });
      const orgId = "11111111-1111-4111-8111-111111111111";
      const channelId = "22222222-2222-4222-8222-222222222222";
      const convId = "33333333-3333-4333-8333-333333333333";
      await client.db.execute(sql`insert into organizations (id, name, timezone) values (${orgId}, 'Org', 'Europe/Madrid')`);
      await client.db.execute(sql`insert into channels (id, organization_id, provider, display_name, external_account_id, status, capabilities)
        values (${channelId}, ${orgId}, 'simulated', 'Canal', 'ext-1', 'active', '{}'::jsonb)`);
      await client.db.execute(sql`insert into conversations (id, organization_id, channel_id, identity_id)
        values (${convId}, ${orgId}, ${channelId}, '44444444-4444-4444-8444-444444444444')`);
      await client.db.execute(sql`insert into messages (id, organization_id, conversation_id, seq, direction, author_type, content_type, client_ref)
        values ('55555555-5555-4555-8555-555555555555', ${orgId}, ${convId}, 1, 'inbound', 'contact', 'text', 'ref-1')`);

      await migrateDatabase(client);

      const rows = await client.db.execute<{ channel_id: string; origin: string; history_state: string }>(
        sql`select m.channel_id, m.origin, c.history_state from messages m join conversations c on c.id = m.conversation_id`,
      );
      expect(rows.rows).toEqual([{ channel_id: channelId, origin: "realtime", history_state: "pending" }]);
    } finally {
      await client.close();
    }
  });
});
