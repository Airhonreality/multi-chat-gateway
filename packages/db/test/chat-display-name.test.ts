import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DbClient } from "../src/connection";
import { DrizzleConversationRepository } from "../src/repositories";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/** chat_display_name: un guardado nuevo lo sustituye; un objeto sin nombre no borra el que ya hay. */
describe("conversations.chat_display_name: se rellena y nunca se borra con un guardado sin nombre", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let repo: DrizzleConversationRepository;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    repo = new DrizzleConversationRepository(client.db);
  });

  afterEach(async () => {
    await client.close();
  });

  async function leer() {
    const c = await repo.findById(f.conversationId, f.orgId);
    if (!c) throw new Error("conversación inexistente en la prueba");
    return c;
  }

  it("guarda el nombre del chat, lo conserva en guardados sin nombre y lo actualiza cuando cambia", async () => {
    const stale = await leer();
    expect(stale.chatDisplayName ?? null).toBeNull();

    await repo.save({ ...stale, chatDisplayName: "Ana agenda" });
    expect((await leer()).chatDisplayName).toBe("Ana agenda");

    await repo.save({ ...stale, chatDisplayName: null });
    expect((await leer()).chatDisplayName).toBe("Ana agenda");

    await repo.save({ ...stale, chatDisplayName: "Ana nueva" });
    expect((await leer()).chatDisplayName).toBe("Ana nueva");
  });
});
