import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { type Db, type DbClient, type PgliteDbClient, openDatabase } from "../src/connection";
import { migrateDatabase } from "../src/migrate";
import * as schema from "../src/schema";
import { channelIdentityId } from "@agency/core";

// Plantilla migrada una vez por proceso; cada prueba trabaja sobre una copia (clone) aislada.
let template: Promise<PGlite> | null = null;

/** Base PGlite en memoria con todas las migraciones aplicadas (copia independiente). */
export async function openMigrated(): Promise<PgliteDbClient> {
  if (!template) {
    template = (async () => {
      const base = await openDatabase();
      await migrateDatabase(base);
      return base.pg;
    })();
  }
  const pg = (await (await template).clone()) as PGlite;
  return {
    driver: "pglite",
    pg,
    db: drizzle(pg, { schema }) as unknown as Db,
    close: () => pg.close(),
  };
}

export interface ConversationFixture {
  orgId: string;
  channelId: string;
  contactId: string;
  identityId: string;
  conversationId: string;
  externalId: string;
}

/** Organización, canal, contacto, identidad y conversación mínimos. Usa la conexión de servicio. */
export async function createConversation(
  client: DbClient,
  opts: { automode?: "AI_ON" | "HUMAN"; version?: number } = {},
): Promise<ConversationFixture> {
  const db = client.db;
  const orgId = randomUUID();
  const channelId = randomUUID();
  await db.insert(schema.organizations).values({ id: orgId, name: "Carpintería de prueba", timezone: "Europe/Madrid" });
  await db.insert(schema.channels).values({
    id: channelId,
    organizationId: orgId,
    provider: "simulated",
    displayName: "Canal de prueba",
    externalAccountId: randomUUID(),
    status: "active",
    capabilities: {},
  });
  const [contact] = await db
    .insert(schema.contacts)
    .values({ organizationId: orgId, displayName: "Cliente" })
    .returning({ id: schema.contacts.id });
  const externalId = `+3460${randomUUID().replace(/\D/g, "").slice(0, 7)}`;
  // Vínculo contacto-identidad externa (contact_identities). La conversación usa el uuid estable.
  await db
    .insert(schema.contactIdentities)
    .values({ organizationId: orgId, contactId: contact!.id, channelId, externalId });
  const [conversation] = await db
    .insert(schema.conversations)
    .values({
      organizationId: orgId,
      channelId,
      contactId: contact!.id,
      identityId: channelIdentityId(orgId, externalId),
      automode: opts.automode ?? "AI_ON",
      version: opts.version ?? 0,
    })
    .returning({ id: schema.conversations.id });
  return {
    orgId,
    channelId,
    contactId: contact!.id,
    identityId: channelIdentityId(orgId, externalId),
    conversationId: conversation!.id,
    externalId,
  };
}
