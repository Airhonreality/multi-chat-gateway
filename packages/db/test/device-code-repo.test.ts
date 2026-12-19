import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../src/schema";
import { DeviceCodeRepository, GatewayRepository, type DbClient } from "../src";
import { openMigrated } from "./helpers";

/*
 * Códigos de dispositivo del gateway (ADR-017) sobre PGlite migrado con RLS: capacidad, listado de
 * pendientes, aprobación y recogida de un solo uso, caducidad y aislamiento entre organizaciones.
 */

let client: DbClient;
let repo: DeviceCodeRepository;
let gateways: GatewayRepository;
let orgA: string;
let orgB: string;

const NOW = new Date("2026-12-17T10:00:00.000Z");
const TEN_MIN = 10 * 60 * 1000;

beforeAll(async () => {
  client = await openMigrated();
  repo = new DeviceCodeRepository(client.db);
  gateways = new GatewayRepository(client.db);
  orgA = randomUUID();
  orgB = randomUUID();
  await client.db.insert(schema.organizations).values([
    { id: orgA, name: "Org A", timezone: "Europe/Madrid" },
    { id: orgB, name: "Org B", timezone: "Europe/Madrid" },
  ]);
});

afterAll(async () => {
  await client.close();
});

async function insertCode(
  organizationId: string,
  opts: { requestedAt?: Date; ttlMs?: number; maxPending?: number; hash?: string } = {},
): Promise<{ id: string; result: "created" | "full" }> {
  const requestedAt = opts.requestedAt ?? NOW;
  const id = randomUUID();
  const result = await repo.insertIfCapacity({
    organizationId,
    id,
    codeHash: opts.hash ?? randomUUID(),
    requestedAt,
    expiresAt: new Date(requestedAt.getTime() + (opts.ttlMs ?? TEN_MIN)),
    maxPending: opts.maxPending ?? 5,
  });
  return { id, result };
}

async function newGateway(organizationId: string): Promise<{ gatewayId: string; channelId: string }> {
  const gatewayId = randomUUID();
  const { channelId } = await gateways.createBaileysGateway({
    organizationId,
    membershipId: null,
    gatewayId,
    displayName: "WhatsApp",
    capabilities: {},
    secretName: `gateway.${gatewayId}.shared_secret`,
  });
  return { gatewayId, channelId };
}

describe("códigos de dispositivo: capacidad y listado", () => {
  it("respeta el máximo de pendientes por organización", async () => {
    const org = randomUUID();
    await client.db.insert(schema.organizations).values({ id: org, name: "Cap", timezone: "UTC" });
    for (let i = 0; i < 2; i++) expect((await insertCode(org, { maxPending: 2 })).result).toBe("created");
    expect((await insertCode(org, { maxPending: 2 })).result).toBe("full");
  });

  it("los códigos caducados y aprobados no cuentan como pendientes", async () => {
    const org = randomUUID();
    await client.db.insert(schema.organizations).values({ id: org, name: "Caducados", timezone: "UTC" });
    await insertCode(org, { requestedAt: new Date(NOW.getTime() - 3 * TEN_MIN), maxPending: 1 });
    expect((await insertCode(org, { maxPending: 1 })).result).toBe("created");
  });

  it("listPending devuelve solo los pendientes y no caducados, de la organización pedida", async () => {
    const org = randomUUID();
    await client.db.insert(schema.organizations).values({ id: org, name: "Listado", timezone: "UTC" });
    const vieja = await insertCode(org, { requestedAt: new Date(NOW.getTime() - 20 * 60 * 1000) });
    const vigente = await insertCode(org, { requestedAt: new Date(NOW.getTime() - 60 * 1000) });
    const listado = await repo.listPending(org, NOW);
    expect(listado.map((r) => r.id)).toEqual([vigente.id]);
    expect(listado.map((r) => r.id)).not.toContain(vieja.id);
    expect(await repo.listPending(orgB, NOW)).toEqual([]);
  });
});

describe("códigos de dispositivo: aprobación y recogida de un solo uso", () => {
  it("aprobar una vez funciona; una segunda aprobación no", async () => {
    const { id } = await insertCode(orgA);
    const gw = await newGateway(orgA);
    const first = await repo.markApproved(orgA, id, { ...gw, membershipId: null, now: NOW });
    const second = await repo.markApproved(orgA, id, { ...gw, membershipId: null, now: NOW });
    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it("no aprueba un código caducado", async () => {
    const { id } = await insertCode(orgA, { requestedAt: new Date(NOW.getTime() - 2 * TEN_MIN) });
    const gw = await newGateway(orgA);
    expect(await repo.markApproved(orgA, id, { ...gw, membershipId: null, now: NOW })).toBe(false);
  });

  it("markConsumed solo tiene efecto una vez y solo tras la aprobación", async () => {
    const { id } = await insertCode(orgA, { hash: "h-consumo" });
    expect(await repo.markConsumed(orgA, id, NOW)).toBe(false);
    const gw = await newGateway(orgA);
    await repo.markApproved(orgA, id, { ...gw, membershipId: null, now: NOW });
    expect(await repo.markConsumed(orgA, id, NOW)).toBe(true);
    expect(await repo.markConsumed(orgA, id, NOW)).toBe(false);
    const row = await repo.findByHash(orgA, "h-consumo");
    expect(row?.consumedAt).toEqual(NOW);
    expect(row?.gatewayId).toBe(gw.gatewayId);
    expect(row?.channelId).toBe(gw.channelId);
  });

  it("un código de una organización no es visible ni aprobable desde otra", async () => {
    const { id } = await insertCode(orgA, { hash: "h-aislado" });
    expect(await repo.findByHash(orgB, "h-aislado")).toBeNull();
    const gw = await newGateway(orgB);
    expect(await repo.markApproved(orgB, id, { ...gw, membershipId: null, now: NOW })).toBe(false);
  });

  it("findByHash no devuelve el código en claro: solo su hash", async () => {
    await insertCode(orgA, { hash: "h-busqueda" });
    const row = await repo.findByHash(orgA, "h-busqueda");
    expect(row?.codeHash).toBe("h-busqueda");
    expect(Object.keys(row ?? {})).not.toContain("code");
  });
});
