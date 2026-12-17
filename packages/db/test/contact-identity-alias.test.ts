import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { type DbClient } from "../src/connection";
import { DrizzleContactIdentityRepository } from "../src/repositories";
import * as schema from "../src/schema";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/**
 * Identidad alternativa (@lid) de un contacto: contact_identities guarda el @lid junto al número del
 * mismo contacto. Guardarlo dos veces no duplica la fila ni cambia el contacto ya asociado.
 */
describe("identidad alternativa de contacto (@lid)", () => {
  let client: DbClient;
  let f: ConversationFixture;
  const LID = "280293961420929@lid";

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
  });

  afterEach(async () => {
    await client.close();
  });

  const rowsFor = (externalId: string) =>
    client.db
      .select()
      .from(schema.contactIdentities)
      .where(and(eq(schema.contactIdentities.channelId, f.channelId), eq(schema.contactIdentities.externalId, externalId)));

  it("guarda el @lid como identidad del contacto y es idempotente", async () => {
    const repo = new DrizzleContactIdentityRepository(client.db);
    const input = {
      organizationId: f.orgId,
      contactId: f.contactId,
      channelId: f.channelId,
      externalId: LID,
      seenAt: new Date("2026-12-15T02:11:02Z"),
    };

    await repo.saveAlias(input);
    await repo.saveAlias({ ...input, seenAt: new Date("2026-12-15T03:00:00Z") });

    const rows = await rowsFor(LID);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.contactId).toBe(f.contactId);
    expect(rows[0]!.firstSeenAt?.toISOString()).toBe("2026-12-15T02:11:02.000Z");
  });

  it("no reasigna un @lid que ya pertenece a otro contacto", async () => {
    const repo = new DrizzleContactIdentityRepository(client.db);
    const [other] = await client.db
      .insert(schema.contacts)
      .values({ organizationId: f.orgId, displayName: "Otro contacto" })
      .returning({ id: schema.contacts.id });
    await repo.saveAlias({ organizationId: f.orgId, contactId: f.contactId, channelId: f.channelId, externalId: LID, seenAt: new Date() });
    await repo.saveAlias({ organizationId: f.orgId, contactId: other!.id, channelId: f.channelId, externalId: LID, seenAt: new Date() });

    const rows = await rowsFor(LID);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.contactId).toBe(f.contactId);
  });

  it("devuelve el contacto de un @lid guardado y null si no hay alias", async () => {
    const repo = new DrizzleContactIdentityRepository(client.db);
    await repo.saveAlias({ organizationId: f.orgId, contactId: f.contactId, channelId: f.channelId, externalId: LID, seenAt: new Date() });

    const found = await repo.findContactIdByExternalId!({ organizationId: f.orgId, channelId: f.channelId, externalId: LID });
    const missing = await repo.findContactIdByExternalId!({ organizationId: f.orgId, channelId: f.channelId, externalId: "999@lid" });
    expect(found).toBe(f.contactId);
    expect(missing).toBeNull();
  });
});
