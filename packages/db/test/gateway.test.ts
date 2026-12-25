import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import * as schema from "../src/schema";
import { GatewayRepository, type DbClient, withTenant } from "../src";
import { openMigrated, createConversation } from "./helpers";

/*
 * Gateway Baileys en Postgres (PGlite con todas las migraciones): cola de comandos (enqueue, reclamo,
 * acuse, cancelación), eventos de salud con QR, auditoría sin valores y aislamiento por organización.
 */

let client: DbClient;
let repo: GatewayRepository;

beforeAll(async () => {
  client = await openMigrated();
  repo = new GatewayRepository(client.db);
});

afterAll(async () => {
  await client.close();
});

async function newGateway(orgId: string | null = null) {
  const fixture = orgId ? null : await createConversation(client);
  const organizationId = orgId ?? fixture!.orgId;
  const gatewayId = randomUUID();
  const { channelId } = await repo.createBaileysGateway({
    organizationId,
    membershipId: null,
    gatewayId,
    displayName: "Gateway de prueba",
    capabilities: {},
    secretName: `gateway.${gatewayId}.shared_secret`,
  });
  return { organizationId, gatewayId, channelId, conversation: fixture };
}

describe("cola de comandos del gateway", () => {
  it("barrido: un delivered sin acuse pasa a unknown tras el plazo; nunca vuelve a queued", async () => {
    const g = await newGateway();
    const store = repo.commandStore();
    const base = { organizationId: g.organizationId, channelId: g.channelId, gatewayId: g.gatewayId, jid: "34600000002@s.whatsapp.net", text: "hola" };
    const t0 = new Date("2026-01-02T10:00:00Z");
    const viejo = randomUUID();
    const reciente = randomUUID();
    const encolado = randomUUID();
    await store.enqueue({ ...base, id: viejo, now: t0 });
    await store.claim(g.gatewayId, 1, t0);
    const t1 = new Date("2026-01-02T10:20:00Z");
    await store.enqueue({ ...base, id: reciente, now: t1 });
    await store.claim(g.gatewayId, 1, t1);
    await store.enqueue({ ...base, id: encolado, now: t1 });

    const corte = new Date("2026-01-02T10:10:00Z");
    expect(await store.reapDelivered(corte, corte)).toBe(1);
    expect(await store.find(viejo, g.organizationId)).toMatchObject({ status: "unknown", errorCode: "DELIVERED_TIMEOUT", text: null });
    expect(await store.find(reciente, g.organizationId)).toMatchObject({ status: "delivered" });
    expect(await store.find(encolado, g.organizationId)).toMatchObject({ status: "queued" });
    // Un acuse tardío no aplica, y el barrido no devuelve nada a la cola.
    expect(await store.ack(g.gatewayId, viejo, { status: "sent", providerMessageId: "wa-tarde" }, corte)).toBe(false);
    const reclamados = await store.claim(g.gatewayId, 10, corte);
    expect(reclamados.map((c) => c.id)).toEqual([encolado]);
  });

  it("encola una vez por id (idempotente) y reclama en orden, solo para su gateway", async () => {
    const g = await newGateway();
    const store = repo.commandStore();
    const base = { organizationId: g.organizationId, channelId: g.channelId, gatewayId: g.gatewayId, jid: "34600000001@s.whatsapp.net", text: "hola", now: new Date("2026-01-01T10:00:00Z") };
    const id1 = randomUUID();
    const id2 = randomUUID();
    expect((await store.enqueue({ ...base, id: id1 })).created).toBe(true);
    expect((await store.enqueue({ ...base, id: id1 })).created).toBe(false);
    expect((await store.enqueue({ ...base, id: id2, now: new Date("2026-01-01T10:00:01Z") })).created).toBe(true);

    const other = await newGateway(g.organizationId);
    const claimedByOther = await store.claim(other.gatewayId, 10, new Date());
    expect(claimedByOther).toEqual([]);

    const claimed = await store.claim(g.gatewayId, 10, new Date("2026-01-01T10:01:00Z"));
    expect(claimed.map((c) => c.id)).toEqual([id1, id2]);
    expect(claimed.every((c) => c.status === "delivered")).toBe(true);
    // Ya reclamados: una segunda consulta no devuelve nada.
    expect(await store.claim(g.gatewayId, 10, new Date())).toEqual([]);
  });

  it("el acuse solo vale si el comando es del gateway y está entregado; borra el texto", async () => {
    const g = await newGateway();
    const store = repo.commandStore();
    const id = randomUUID();
    await store.enqueue({ id, organizationId: g.organizationId, channelId: g.channelId, gatewayId: g.gatewayId, jid: "34600000002@s.whatsapp.net", text: "texto secreto", now: new Date() });
    // Sin reclamar, el acuse no aplica.
    expect(await store.ack(g.gatewayId, id, { status: "sent", providerMessageId: "X1" }, new Date())).toBe(false);
    await store.claim(g.gatewayId, 10, new Date());
    const stranger = await newGateway(g.organizationId);
    expect(await store.ack(stranger.gatewayId, id, { status: "sent", providerMessageId: "X1" }, new Date())).toBe(false);
    expect(await store.ack(g.gatewayId, id, { status: "sent", providerMessageId: "3EB0AAA" }, new Date())).toBe(true);
    const row = await store.find(id, g.organizationId);
    expect(row).toMatchObject({ status: "sent", providerMessageId: "3EB0AAA", text: null });
    // Un segundo acuse no cambia nada.
    expect(await store.ack(g.gatewayId, id, { status: "unknown", code: "X" }, new Date())).toBe(false);
  });

  it("cancela solo los comandos en cola", async () => {
    const g = await newGateway();
    const store = repo.commandStore();
    const queued = randomUUID();
    const delivered = randomUUID();
    const base = { organizationId: g.organizationId, channelId: g.channelId, gatewayId: g.gatewayId, jid: "34600000003@s.whatsapp.net", text: "t", now: new Date() };
    await store.enqueue({ ...base, id: queued });
    await store.enqueue({ ...base, id: delivered });
    await store.claim(g.gatewayId, 1, new Date());
    // El reclamo toma el primero en orden: `queued` pasa a entregado; el segundo sigue en cola.
    expect(await store.cancelIfQueued(queued, g.organizationId, new Date())).toBe(false);
    expect(await store.cancelIfQueued(delivered, g.organizationId, new Date())).toBe(true);
    expect((await store.find(delivered, g.organizationId))?.status).toBe("cancelled");
  });

  it("aislamiento: otra organización no ve ni cancela el comando", async () => {
    const g = await newGateway();
    const other = await newGateway();
    const store = repo.commandStore();
    const id = randomUUID();
    await store.enqueue({ id, organizationId: g.organizationId, channelId: g.channelId, gatewayId: g.gatewayId, jid: "34600000004@s.whatsapp.net", text: "t", now: new Date() });
    expect(await store.find(id, other.organizationId)).toBeNull();
    expect(await store.cancelIfQueued(id, other.organizationId, new Date())).toBe(false);
  });
});

describe("salud del gateway", () => {
  it("el QR se guarda como evento y el más reciente sustituye al anterior", async () => {
    const g = await newGateway();
    await repo.recordHealth(g.organizationId, g.channelId, g.gatewayId, "qr", { qr: "2@primero" }, new Date("2026-01-01T10:00:00Z"));
    await repo.recordHealth(g.organizationId, g.channelId, g.gatewayId, "qr", { qr: "2@segundo" }, new Date("2026-01-01T10:00:20Z"));
    const latest = await repo.latestQr(g.organizationId, g.channelId);
    expect(latest?.qr).toBe("2@segundo");
    const events = await client.db.select().from(schema.channelHealthEvents).where(sql`channel_id = ${g.channelId}`);
    expect(events.filter((e) => e.kind === "gateway.qr")).toHaveLength(1);
  });

  it("conectado activa el canal; la auditoría de eventos no contiene el QR", async () => {
    const g = await newGateway();
    await repo.recordHealth(g.organizationId, g.channelId, g.gatewayId, "qr", { qr: "2@SECRETO-QR-123" }, new Date());
    await repo.recordHealth(g.organizationId, g.channelId, g.gatewayId, "connected", { platform: "linux" }, new Date());
    const [channel] = await client.db.select().from(schema.channels).where(sql`id = ${g.channelId}`);
    expect(channel?.status).toBe("active");
    const audit = await client.db.select().from(schema.auditLog).where(sql`organization_id = ${g.organizationId}`);
    expect(JSON.stringify(audit)).not.toContain("SECRETO-QR-123");
    expect(audit.some((a) => a.action === "channel.gateway_connected")).toBe(true);
  });

  it("el latido actualiza el gateway sin añadir eventos de canal", async () => {
    const g = await newGateway();
    const before = await client.db.select().from(schema.channelHealthEvents).where(sql`channel_id = ${g.channelId}`);
    await repo.recordHeartbeat(g.gatewayId, { version: "1.2.3", connected: true }, new Date("2026-01-01T10:00:30Z"));
    const after = await client.db.select().from(schema.channelHealthEvents).where(sql`channel_id = ${g.channelId}`);
    expect(after.length).toBe(before.length);
    const row = await repo.findById(g.gatewayId);
    expect(row).toMatchObject({ status: "online", version: "1.2.3", organizationId: g.organizationId });
  });

  it("la tabla de comandos tiene RLS forzado y la política por organización", async () => {
    const res = await client.db.execute<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      sql`select relrowsecurity, relforcerowsecurity from pg_class where relname = 'gateway_commands'`,
    );
    expect(res.rows[0]).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    const g = await newGateway();
    const visible = await withTenant(client.db, g.organizationId, (tx) =>
      tx.execute<{ n: number }>(sql`select count(*)::int as n from gateway_commands`),
    );
    expect(visible.rows[0]).toMatchObject({ n: 0 });
  });
});
