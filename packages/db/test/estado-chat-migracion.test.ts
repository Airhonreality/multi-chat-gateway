import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { type DbClient } from "../src/connection";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/*
 * H5 (base): la migración 0014 es aditiva. Añade pinned_at, archived y wa_conversation_timestamp a conversations; las
 * conversaciones que ya existían quedan sin fijar, no archivadas y sin hora de WhatsApp. Ninguna columna anterior se quita.
 */

function filas(res: unknown): Array<Record<string, unknown>> {
  return (Array.isArray(res) ? res : (res as { rows: Array<Record<string, unknown>> }).rows) as Array<Record<string, unknown>>;
}

describe("H5: migración aditiva de conversations", () => {
  let client: DbClient;
  let f: ConversationFixture;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
  });

  afterEach(async () => {
    await client.close();
  });

  it("añade las tres columnas con su tipo, su nulidad y su valor por defecto", async () => {
    const res = await client.db.execute(sql`
      select column_name, data_type, is_nullable, column_default
      from information_schema.columns
      where table_name = 'conversations' and column_name in ('pinned_at', 'archived', 'wa_conversation_timestamp')
      order by column_name`);
    expect(filas(res)).toEqual([
      { column_name: "archived", data_type: "boolean", is_nullable: "NO", column_default: "false" },
      { column_name: "pinned_at", data_type: "timestamp with time zone", is_nullable: "YES", column_default: null },
      { column_name: "wa_conversation_timestamp", data_type: "timestamp with time zone", is_nullable: "YES", column_default: null },
    ]);
  });

  it("una conversación existente queda sin fijar, no archivada y sin hora de WhatsApp", async () => {
    const res = await client.db.execute(sql`
      select pinned_at, archived, wa_conversation_timestamp from conversations where id = ${f.conversationId}`);
    expect(filas(res)).toEqual([{ pinned_at: null, archived: false, wa_conversation_timestamp: null }]);
  });

  it("las columnas anteriores siguen (no se quitó nada)", async () => {
    const res = await client.db.execute(sql`
      select count(*)::int as n from information_schema.columns
      where table_name = 'conversations' and column_name in ('last_message_at', 'chat_jid', 'history_state', 'last_seq', 'version')`);
    expect(filas(res)).toEqual([{ n: 5 }]);
  });
});
