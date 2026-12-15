import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../src/schema";
import { type DbClient, withTenant } from "../src/connection";
import {
  createLiveContainer,
  createBaileysChannel,
  type LiveContainer,
  type CreateBaileysChannelOptions,
} from "../src/live-container";
import { GatewayRepository } from "../src";
import { DevSecretsPort } from "@agency/mock";
import type { OutboundMessageV1 } from "@agency/contracts";
import type { SendContext } from "@agency/core";
import { BaileysGatewayChannel } from "@agency/channel-baileys-client";
import { openMigrated } from "./helpers";

/*
 * Canal Baileys cableado al contenedor live: se crea con el store de comandos de la base y su
 * resolveTarget consulta contact_identities (canal -> gateway online -> identidad externa como jid).
 */

async function setupBaileys(client: DbClient) {
  const db = client.db;
  const orgId = randomUUID();
  const channelId = randomUUID();
  const gatewayId = randomUUID();
  const contactId = randomUUID();
  const conversationId = randomUUID();
  const externalId = "+34600000001";
  await db.insert(schema.organizations).values({ id: orgId, name: "Org WhatsApp", timezone: "UTC" });
  await db.insert(schema.channels).values({
    id: channelId,
    organizationId: orgId,
    provider: "baileys-gateway",
    displayName: "WhatsApp",
    externalAccountId: gatewayId,
    status: "active",
    capabilities: {},
  });
  await db.insert(schema.gateways).values({ id: gatewayId, organizationId: orgId, channelId, label: "Gateway", status: "online" });
  await db.insert(schema.contacts).values({ id: contactId, organizationId: orgId, displayName: "Cliente" });
  await db.insert(schema.contactIdentities).values({ organizationId: orgId, contactId, channelId, externalId });
  await db.insert(schema.conversations).values({
    id: conversationId,
    organizationId: orgId,
    channelId,
    contactId,
    identityId: randomUUID(),
    automode: "HUMAN",
  });
  return { orgId, channelId, gatewayId, contactId, conversationId, externalId };
}

function outbound(clientRef = randomUUID()): OutboundMessageV1 {
  return { schemaVersion: 1, conversationId: randomUUID(), clientRef, content: { type: "text", text: "hola" } };
}

function sendCtx(orgId: string, conversationId: string): SendContext {
  return { organizationId: orgId, conversationId, actor: "human" };
}

describe("createBaileysChannel (resolveTarget desde la base)", () => {
  let client: DbClient;

  beforeAll(async () => {
    client = await openMigrated();
  });

  afterAll(async () => {
    await client.close();
  });

  it("envía y encola el comando con jid, gateway y canal resueltos de contact_identities", async () => {
    const s = await setupBaileys(client);
    const store = new GatewayRepository(client.db).commandStore();
    const channel = createBaileysChannel({ client, store, clock: { now: () => new Date() }, ackTimeoutMs: 0 });
    expect(channel).toBeInstanceOf(BaileysGatewayChannel);

    const clientRef = randomUUID();
    const result = await channel.send(outbound(clientRef), sendCtx(s.orgId, s.conversationId));
    expect(result.ok).toBe(true);

    const row = await store.find(clientRef, s.orgId);
    expect(row).not.toBeNull();
    expect(row!.jid).toBe(s.externalId);
    expect(row!.gatewayId).toBe(s.gatewayId);
    expect(row!.channelId).toBe(s.channelId);
    // ackTimeoutMs 0 => se cancela antes de que el gateway lo reclame.
    expect(row!.status).toBe("cancelled");
  });

  it("no hay target si el gateway del canal no está online", async () => {
    const s = await setupBaileys(client);
    await withTenant(client.db, s.orgId, async (tx) => {
      await tx.update(schema.gateways).set({ status: "never_connected" }).where(eq(schema.gateways.id, s.gatewayId));
    });
    const store = new GatewayRepository(client.db).commandStore();
    const channel = createBaileysChannel({ client, store, clock: { now: () => new Date() }, ackTimeoutMs: 0 });
    const result = await channel.send(outbound(), sendCtx(s.orgId, s.conversationId));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_NUMBER");
  });

  it("no hay target si no hay contacto ni identidad para la conversación", async () => {
    const s = await setupBaileys(client);
    await withTenant(client.db, s.orgId, async (tx) => {
      await tx.delete(schema.contactIdentities).where(eq(schema.contactIdentities.contactId, s.contactId));
      await tx.update(schema.conversations).set({ contactId: null }).where(eq(schema.conversations.id, s.conversationId));
    });
    const store = new GatewayRepository(client.db).commandStore();
    const channel = createBaileysChannel({ client, store, clock: { now: () => new Date() }, ackTimeoutMs: 0 });
    const result = await channel.send(outbound(), sendCtx(s.orgId, s.conversationId));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_NUMBER");
  });

  it("devuelve un canal con id baileys-gateway a partir de CreateBaileysChannelOptions", () => {
    const opts: CreateBaileysChannelOptions = {
      client: { db: {} as unknown as Parameters<typeof createBaileysChannel>[0]["client"], close: async () => undefined },
      store: {} as unknown as Parameters<typeof createBaileysChannel>[0]["store"],
      clock: { now: () => new Date() },
    };
    const channel = createBaileysChannel(opts);
    expect(channel.id).toBe("baileys-gateway");
  });
});

describe("LiveContainer: canal por defecto simulado y getChannelFor", () => {
  let client: DbClient;
  let container: LiveContainer;

  beforeAll(async () => {
    client = await openMigrated();
    container = await createLiveContainer({ pglite: client, secrets: new DevSecretsPort() });
  });

  afterAll(async () => {
    await container.close();
  });

  it("sin gateway Baileys, baileysChannel es null y el default es el simulado", () => {
    expect(container.baileysChannel).toBeNull();
    const simulated = container.getChannelFor("simulated");
    expect(simulated).not.toBeNull();
    expect(simulated!.id).toBe("simulated");
    const baileys = container.getChannelFor("baileys-gateway");
    expect(baileys).not.toBeNull();
    expect(container.baileysChannel).not.toBeNull();
    expect(container.getChannelFor("cloud-api")).toBeNull();
  });
});

describe("routing del canal por defecto del contenedor (no marca enviado sin el canal real)", () => {
  let client: DbClient;
  let container: LiveContainer;

  beforeAll(async () => {
    client = await openMigrated();
    container = await createLiveContainer({ pglite: client, secrets: new DevSecretsPort() });
  });

  afterAll(async () => {
    await container.close();
  });

  it("una conversación de WhatsApp sin gateway online falla con error, nunca 'sent' simulado", async () => {
    const s = await setupBaileys(client);
    await withTenant(client.db, s.orgId, async (tx) => {
      await tx.update(schema.gateways).set({ status: "never_connected" }).where(eq(schema.gateways.id, s.gatewayId));
    });
    const result = await container.channel.send(outbound(), sendCtx(s.orgId, s.conversationId));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_NUMBER");
  });

  it("una conversación del proveedor simulado sigue enviándose por el simulador", async () => {
    const orgId = randomUUID();
    const channelId = randomUUID();
    const contactId = randomUUID();
    const conversationId = randomUUID();
    await client.db.insert(schema.organizations).values({ id: orgId, name: "Org sim", timezone: "UTC" });
    await client.db.insert(schema.channels).values({
      id: channelId,
      organizationId: orgId,
      provider: "simulated",
      displayName: "Sim",
      externalAccountId: randomUUID(),
      status: "active",
      capabilities: {},
    });
    await client.db.insert(schema.contacts).values({ id: contactId, organizationId: orgId, displayName: "Sim" });
    await client.db.insert(schema.conversations).values({
      id: conversationId,
      organizationId: orgId,
      channelId,
      contactId,
      identityId: randomUUID(),
      automode: "HUMAN",
    });
    const result = await container.channel.send(outbound(), sendCtx(orgId, conversationId));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.providerMessageId).toMatch(/^sim-msg-/);
  });

  it("sin identidad guardada, el destino es el chat_jid del hilo", async () => {
    const s = await setupBaileys(client);
    await withTenant(client.db, s.orgId, async (tx) => {
      await tx.delete(schema.contactIdentities).where(eq(schema.contactIdentities.contactId, s.contactId));
      await tx
        .update(schema.conversations)
        .set({ chatJid: "573126314409@s.whatsapp.net" })
        .where(eq(schema.conversations.id, s.conversationId));
    });
    const store = new GatewayRepository(client.db).commandStore();
    const channel = createBaileysChannel({ client, store, clock: { now: () => new Date() }, ackTimeoutMs: 0 });
    const clientRef = randomUUID();
    const result = await channel.send(outbound(clientRef), sendCtx(s.orgId, s.conversationId));
    expect(result.ok).toBe(true);
    const row = await store.find(clientRef, s.orgId);
    expect(row!.jid).toBe("573126314409@s.whatsapp.net");
  });
});
