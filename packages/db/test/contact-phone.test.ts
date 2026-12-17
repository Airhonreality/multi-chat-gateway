import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { DbClient } from "../src/connection";
import { DrizzleContactRepository } from "../src/repositories";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/** findByPhoneE164 del repositorio Drizzle: la base de contactos tiene el teléfono único por organización. */
describe("contactos: búsqueda por teléfono E.164", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let repo: DrizzleContactRepository;
  const PHONE = "+573126314409";

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    repo = new DrizzleContactRepository(client.db);
  });

  afterEach(async () => {
    await client.close();
  });

  function contact(id: string, phoneE164: string | null, orgId = f.orgId) {
    const now = new Date("2026-12-17T10:00:00Z");
    return {
      id,
      organizationId: orgId,
      displayName: "Contacto",
      phoneE164,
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

  it("encuentra el contacto de la organización con ese teléfono", async () => {
    const id = randomUUID();
    await repo.upsert(contact(id, PHONE));

    const found = await repo.findByPhoneE164(PHONE, f.orgId);

    expect(found?.id).toBe(id);
    expect(found?.phoneE164).toBe(PHONE);
  });

  it("no devuelve contactos de otra organización ni teléfonos distintos", async () => {
    await repo.upsert(contact(randomUUID(), PHONE));

    expect(await repo.findByPhoneE164(PHONE, randomUUID())).toBeNull();
    expect(await repo.findByPhoneE164("+34600000099", f.orgId)).toBeNull();
  });
});
