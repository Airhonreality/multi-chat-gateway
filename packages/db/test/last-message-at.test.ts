import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DbClient } from "../src/connection";
import { DrizzleConversationRepository } from "../src/repositories";
import { ingestInboundText, type IngestTextInput } from "../src/transactions";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/** lastMessageAt = hora del mensaje más reciente por tiempo; nunca retrocede. */
describe("lastMessageAt: nunca retrocede y sube con un entrante más nuevo", () => {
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

  function entrante(over: Partial<IngestTextInput> = {}): IngestTextInput {
    return {
      organizationId: f.orgId,
      channelId: f.channelId,
      providerEventId: "wamid-evt-lma",
      providerMessageId: "wamid-msg-lma",
      externalContactId: f.externalId,
      contactDisplayName: "Cliente",
      text: "?",
      payloadRaw: { raw: true },
      signatureVerified: true,
      ...over,
    };
  }

  it("un guardado con un objeto leído antes no retrocede la hora del último mensaje", async () => {
    const stale = await leer();
    const reciente = new Date("2026-12-15T01:35:41.229Z");
    await repo.save({ ...stale, lastMessageAt: reciente });

    // Objeto obsoleto (hora anterior): no debe pisar la hora más reciente guardada.
    await repo.save({ ...stale, lastMessageAt: new Date("2026-12-14T22:18:50Z") });

    expect((await leer()).lastMessageAt?.toISOString()).toBe(reciente.toISOString());
  });

  it("un entrante más nuevo sube lastMessageAt", async () => {
    const antes = await leer();
    await repo.save({ ...antes, lastMessageAt: new Date("2020-01-01T00:00:00Z") });

    const inicio = Date.now();
    await ingestInboundText(client.db, entrante());

    const despues = (await leer()).lastMessageAt!.getTime();
    expect(despues).toBeGreaterThanOrEqual(inicio - 1000);
    expect(despues).toBeGreaterThan(Date.parse("2020-01-01T00:00:00Z"));
  });

  it("un entrante no baja una hora guardada que ya es más reciente", async () => {
    const futuro = new Date("2099-01-01T00:00:00Z");
    await repo.save({ ...(await leer()), lastMessageAt: futuro });

    await ingestInboundText(client.db, entrante());

    expect((await leer()).lastMessageAt?.toISOString()).toBe(futuro.toISOString());
  });
});
