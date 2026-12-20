import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PgliteDbClient } from "../src/connection";
import { DrizzleContactRepository, DrizzleConversationRepository } from "../src/repositories";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/**
 * Etapa de nombres en la base (C5, D2, AC7): un nombre real no se sustituye por uno provisional en ningún orden de
 * llegada, y el contacto y el chat aplican la misma regla de nombre real.
 */

/** Valores que no son nombre real: handle, marca, JID, teléfono y número corto. */
const PROVISIONALES = ["@usuario", "(sin nombre)", "573126314409", "+57 312 631 4409", "573126314409@lid", "1234"];

describe("nombres en la base: un real no se sustituye por uno provisional (C5, AC7)", () => {
  let client: PgliteDbClient;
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

  async function nombreContacto(id: string): Promise<string | undefined> {
    return (await contacts.findById(id, f.orgId))?.displayName;
  }

  async function nombreChat(): Promise<string | null> {
    return (await conversations.findById(f.conversationId, f.orgId))?.chatDisplayName ?? null;
  }

  async function guardarChat(nombre: string | null): Promise<void> {
    const actual = await conversations.findById(f.conversationId, f.orgId);
    if (!actual) throw new Error("conversación inexistente en la prueba");
    await conversations.save({ ...actual, chatDisplayName: nombre });
  }

  it.each(PROVISIONALES)("contacts.upsert: un real seguido de %s conserva el real", async (provisional) => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, "Ana García"));
    await contacts.upsert(contacto(id, provisional));
    expect(await nombreContacto(id)).toBe("Ana García");
  });

  it("contacts.upsert: un provisional guardado antes (dato legado) se limpia al guardar el contacto sin nombre real", async () => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, "Ana García"));
    // Estado heredado: un handle escrito por una versión anterior, sin pasar por el repositorio.
    await client.pg.query("update contacts set display_name = $1 where id = $2", ["@usuario", id]);
    await contacts.upsert(contacto(id, "(sin nombre)"));
    expect(await nombreContacto(id)).toBe("");
  });

  it.each(PROVISIONALES)("contacts.upsert: un provisional (%s) seguido de un real queda con el real", async (provisional) => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, provisional));
    await contacts.upsert(contacto(id, "Ana García"));
    expect(await nombreContacto(id)).toBe("Ana García");
  });

  it("contacts.upsert: el real sobrevive a una secuencia de provisionales", async () => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, "Ana García"));
    for (const provisional of PROVISIONALES) {
      await contacts.upsert(contacto(id, provisional));
    }
    expect(await nombreContacto(id)).toBe("Ana García");
  });

  it.each(PROVISIONALES)("conversations.save: un real seguido de %s conserva el real del chat", async (provisional) => {
    await guardarChat("Ana García");
    await guardarChat(provisional);
    expect(await nombreChat()).toBe("Ana García");
  });

  it.each(PROVISIONALES)("conversations.save: un provisional (%s) seguido de un real queda con el real del chat", async (provisional) => {
    await guardarChat(provisional);
    await guardarChat("Ana García");
    expect(await nombreChat()).toBe("Ana García");
  });

  it.each(PROVISIONALES)("el contacto y el chat no guardan %s como nombre (la misma regla)", async (valor) => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, valor));
    await guardarChat(valor);
    expect(await nombreContacto(id)).toBe("");
    expect(await nombreChat()).toBeNull();
  });
});
