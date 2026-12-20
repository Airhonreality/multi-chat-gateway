import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { channelIdentityId } from "@agency/core";
import { type DbClient } from "../src/connection";
import { DrizzleHistoryRepository } from "../src/history-repo";
import * as schema from "../src/schema";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

const ID_1 = "c0000000-0000-4000-8000-000000000001";
const ID_2 = "c0000000-0000-4000-8000-000000000002";
const ID_3 = "c0000000-0000-4000-8000-000000000003";
const ID_A = "c0000000-0000-4000-8000-00000000000a";
const ID_B = "c0000000-0000-4000-8000-00000000000b";

/** Vista de progreso (listHistoryConversations): la misma clave de orden que la bandeja (§3.7). */
describe("vista de progreso: misma clave de orden que la bandeja (§3.7)", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let repo: DrizzleHistoryRepository;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    repo = new DrizzleHistoryRepository(client.db);
  });

  afterEach(async () => {
    await client.close();
  });

  /** Chat de historial del canal de la fixture, con id fijo para que el desempate sea verificable. */
  async function chat(id: string, creada: string, ultimo: string | null): Promise<void> {
    const externalId = `+3461${randomUUID().replace(/\D/g, "").slice(0, 9)}`;
    await client.db.insert(schema.conversations).values({
      id,
      organizationId: f.orgId,
      channelId: f.channelId,
      identityId: channelIdentityId(f.orgId, externalId),
      automode: "AI_ON",
      version: 0,
      lastMessageAt: ultimo === null ? null : new Date(ultimo),
      chatJid: `${externalId.replace("+", "")}@s.whatsapp.net`,
      chatKind: "individual",
      createdAt: new Date(creada),
      updatedAt: new Date(creada),
    });
  }

  async function idsDelCanal(...conjunto: string[]): Promise<string[]> {
    const filas = await repo.listHistoryConversations(f.orgId, f.channelId);
    return filas.map((r) => r.id).filter((id) => conjunto.includes(id));
  }

  it("ordena por hora del último mensaje o, si no hay, por creación; desc y sin que los NULL vayan primero", async () => {
    await chat(ID_1, "2026-12-11T00:00:00Z", null); // clave: creación 12-11
    await chat(ID_2, "2026-12-01T00:00:00Z", "2026-12-15T08:30:00Z"); // clave: último mensaje 12-15
    await chat(ID_3, "2026-12-05T00:00:00Z", null); // clave: creación 12-05

    expect(await idsDelCanal(ID_1, ID_2, ID_3)).toEqual([ID_2, ID_1, ID_3]);
  });

  it("a igual clave, id descendente, como la bandeja", async () => {
    await chat(ID_A, "2026-12-11T00:00:00Z", null);
    await chat(ID_B, "2026-12-11T00:00:00Z", null);

    expect(await idsDelCanal(ID_A, ID_B)).toEqual([ID_B, ID_A]);
  });
});
