import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DbClient } from "../src/connection";
import { DrizzleContactRepository, DrizzleConversationRepository } from "../src/repositories";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/**
 * Un handle ("@usuario"), la marca "(sin nombre)" o un identificador numérico nunca se guardan como nombre
 * de contacto ni de chat. El nombre real llega por notify/pushName; si no hay, el campo queda vacío.
 */
describe("persistencia de nombres: un handle o un identificador numérico no se guarda como nombre", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let contacts: DrizzleContactRepository;
  let conversations: DrizzleConversationRepository;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    contacts = new DrizzleContactRepository(client.db);
    conversations = new DrizzleConversationRepository(client.db);
  });

  afterEach(async () => {
    await client.close();
  });

  function contacto(id: string, displayName: string) {
    const now = new Date("2026-12-18T10:00:00Z");
    return {
      id,
      organizationId: f.orgId,
      displayName,
      phoneE164: null,
      email: null,
      tags: [],
      stageId: null,
      projectId: null,
      segment: "lead" as const,
      notesPinned: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  async function nombreDeContacto(id: string): Promise<string | undefined> {
    return (await contacts.findById(id, f.orgId))?.displayName;
  }

  it("contacts.upsert: un handle '@usuario' se guarda como nombre vacío", async () => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, "@usuario"));
    expect(await nombreDeContacto(id)).toBe("");
  });

  it("contacts.upsert: la marca '(sin nombre)' se guarda como nombre vacío", async () => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, "(sin nombre)"));
    expect(await nombreDeContacto(id)).toBe("");
  });

  it("contacts.upsert: un identificador numérico se guarda como nombre vacío", async () => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, "573126314409"));
    expect(await nombreDeContacto(id)).toBe("");
  });

  it("contacts.upsert: un nombre real se guarda tal cual (control)", async () => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, "Ana García"));
    expect(await nombreDeContacto(id)).toBe("Ana García");
  });

  it("conversations.save: un nombre de chat handle no se guarda", async () => {
    const actual = await conversations.findById(f.conversationId, f.orgId);
    await conversations.save({ ...actual!, chatDisplayName: "@usuario" });
    expect((await conversations.findById(f.conversationId, f.orgId))?.chatDisplayName ?? null).toBeNull();
  });

  it("conversations.save: un nombre de chat real se guarda (control)", async () => {
    const actual = await conversations.findById(f.conversationId, f.orgId);
    await conversations.save({ ...actual!, chatDisplayName: "Ana García" });
    expect((await conversations.findById(f.conversationId, f.orgId))?.chatDisplayName).toBe("Ana García");
  });
});
