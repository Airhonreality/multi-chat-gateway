import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { CATALOG, CONVERSATIONS, DevSecretsPort, ORG_CARPINTERIA, ORG_FUNDACION } from "@agency/mock";
import { type DbClient, openDatabase, withTenant } from "../src/connection";
import { createLiveContainer, type LiveContainer } from "../src/live-container";
import * as schema from "../src/schema";
import { openMigrated } from "./helpers";

/* E5 · contenedor live: RLS, siembra, presupuesto, deduplicación, cotizaciones y persistencia. */

const ORG = ORG_CARPINTERIA.id;
const OTHER = ORG_FUNDACION.id;

describe("E5 live: contenedor sobre PGlite con RLS", () => {
  let client: DbClient | undefined;
  let extraDir: string | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
    if (extraDir) await rm(extraDir, { recursive: true, force: true });
    extraDir = undefined;
  });

  async function live(): Promise<LiveContainer> {
    client = await openMigrated();
    return createLiveContainer({ pglite: client, secrets: new DevSecretsPort() });
  }

  it("no admite pglite y databaseUrl a la vez, ni una URL que no sea de Postgres", async () => {
    const client = await openDatabase();
    try {
      await expect(
        createLiveContainer({ pglite: client, databaseUrl: "postgres://ejemplo", secrets: new DevSecretsPort() }),
      ).rejects.toThrow(/no ambos/);
    } finally {
      await client.close();
    }
    await expect(
      createLiveContainer({ databaseUrl: "mysql://ejemplo", secrets: new DevSecretsPort() }),
    ).rejects.toThrow(/postgres/);
  });

  it("sin organización válida las consultas de negocio fallan antes de tocar la base", async () => {
    const c = await live();
    await c.seedFixtures();
    const conversationId = CONVERSATIONS[0]!.id;
    await expect(c.conversations.findById(conversationId, "")).rejects.toThrow(/sin contexto de organización/);
    await expect(c.messages.findByConversation(conversationId, "no-es-uuid")).rejects.toThrow(/sin contexto/);
    await expect(c.receipts.findByProviderMessageId("wamid.seed.0.2", "")).rejects.toThrow(/sin contexto/);
    await expect(withTenant(client!.db, "", async () => 1)).rejects.toThrow(/sin contexto/);
  });

  it("un rol de aplicación sin contexto no ve ninguna fila de negocio", async () => {
    const c = await live();
    await c.seedFixtures();
    const visible = await client!.db.transaction(async (tx) => {
      await tx.execute(sql.raw("set local role app_user"));
      return tx.select().from(schema.conversations);
    });
    expect(visible).toHaveLength(0);
    expect((await c.conversations.findById(CONVERSATIONS[0]!.id, ORG))?.id).toBe(CONVERSATIONS[0]!.id);
  });

  it("siembra los fixtures del mock y es idempotente", async () => {
    const c = await live();
    await c.seedFixtures();
    const drafts = await client!.db.select().from(schema.aiDrafts);
    const messages = await client!.db.select().from(schema.messages);
    await c.seedFixtures();
    expect(await client!.db.select().from(schema.aiDrafts)).toHaveLength(drafts.length);
    expect(await client!.db.select().from(schema.messages)).toHaveLength(messages.length);
    expect(await client!.db.select().from(schema.conversations)).toHaveLength(CONVERSATIONS.length);
    expect(await client!.db.select().from(schema.catalogItems)).toHaveLength(CATALOG.length);
    expect(await c.conversations.findById(CONVERSATIONS[0]!.id, OTHER)).toBeNull();
  });

  it("la siembra reemplaza el control de una fila existente: estado, no leídas, modo, versión y último seq (D99)", async () => {
    const c = await live();
    await c.seedFixtures();
    const base = CONVERSATIONS[0]!;
    await withTenant(client!.db, base.organizationId, async (tx) => {
      await tx
        .update(schema.conversations)
        .set({ status: "closed", unreadCount: 3, automode: "HUMAN", version: 9, lastSeq: 40 })
        .where(eq(schema.conversations.id, base.id));
    });

    await c.seedConversations([{ ...base, status: "open", unreadCount: 0, automode: "AI_ON", version: 2, lastSeq: 7 }]);

    expect(await c.conversations.findById(base.id, base.organizationId)).toMatchObject({
      status: "open",
      unreadCount: 0,
      automode: "AI_ON",
      version: 2,
      lastSeq: 7,
    });
  });

  it("presupuesto de IA: suma por día y organización, sin cruzar organizaciones", async () => {
    const c = await live();
    await c.seedFixtures();
    await c.aiBudget.record(ORG, "2026-11-06", BigInt(1_500));
    await c.aiBudget.record(ORG, "2026-11-06", BigInt(2_500));
    await c.aiBudget.record(ORG, "2026-11-07", BigInt(10));
    expect(await c.aiBudget.spentOn(ORG, "2026-11-06")).toBe(BigInt(4_000));
    expect(await c.aiBudget.spentOn(ORG, "2026-11-07")).toBe(BigInt(10));
    expect(await c.aiBudget.spentOn(OTHER, "2026-11-06")).toBe(BigInt(0));
  });

  it("deduplicación de ai.run: una clave se reserva una vez hasta que se libera", async () => {
    const c = await live();
    const key = `ai-run:${randomUUID()}`;
    expect(await c.aiRunDedupe.claim(key)).toBe(true);
    expect(await c.aiRunDedupe.claim(key)).toBe(false);
    await c.aiRunDedupe.release(key);
    expect(await c.aiRunDedupe.claim(key)).toBe(true);
  });

  it("cotizaciones: guarda y recupera importes en unidades menores y líneas congeladas", async () => {
    const c = await live();
    await c.seedFixtures();
    const item = CATALOG[0]!;
    const quoteId = randomUUID();
    const contactId = CONVERSATIONS[0]!.contactId!;
    await c.quotes.save({
      id: quoteId,
      organizationId: ORG,
      contactId,
      projectId: null,
      status: "draft",
      currency: "EUR",
      subtotalMinor: BigInt(1_000),
      taxMinor: BigInt(0),
      totalMinor: BigInt(1_000),
      lines: [{
        catalogItemId: item.id,
        sku: item.sku,
        name: item.name,
        unit: item.unit,
        quantity: 2,
        unitPriceMinor: BigInt(500),
        currency: "EUR",
        lineTotalMinor: BigInt(1_000),
      }],
      validUntil: null,
      createdByMembershipId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const found = await c.quotes.findById(quoteId, ORG);
    expect(found?.totalMinor).toBe(BigInt(1_000));
    expect(found?.lines[0]?.unitPriceMinor).toBe(BigInt(500));
    expect(found?.lines[0]?.lineTotalMinor).toBe(BigInt(1_000));
    expect(await c.quotes.findById(quoteId, OTHER)).toBeNull();
  });

  it("persistencia en disco: los datos sobreviven a cerrar y reabrir la base", async () => {
    extraDir = await mkdtemp(path.join(tmpdir(), "agency-live-"));
    const first = await openDatabase(extraDir);
    const c1 = await createLiveContainer({ pglite: first, secrets: new DevSecretsPort() });
    await c1.seedFixtures();
    await c1.close();
    await first.close();

    const second = await openDatabase(extraDir);
    const c2 = await createLiveContainer({ pglite: second, secrets: new DevSecretsPort() });
    try {
      const conv = await c2.conversations.findById(CONVERSATIONS[0]!.id, ORG);
      expect(conv?.id).toBe(CONVERSATIONS[0]!.id);
      expect(await c2.messages.findByConversation(CONVERSATIONS[0]!.id, ORG)).toHaveLength(2);
    } finally {
      await second.close();
    }
    client = undefined;
  }, 60_000);
});
