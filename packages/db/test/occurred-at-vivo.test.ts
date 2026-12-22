import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { HistoryEventV2, InboundEventV1 } from "@agency/contracts";
import { channelIdentityId, ingestHistoryEvent, ingestInbound } from "@agency/core";
import { type DbClient } from "../src/connection";
import { crearUnidadDeTrabajo } from "../src/live-container";
import { medirInvariantesHistorial } from "../src/invariantes-historial";
import { repararOrdenHistorialEnBase } from "../src/reparacion-orden-historial";
import { createRepositories } from "../src/repositories";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/*
 * H2 sobre una base PGlite con SQL real: la ingesta en vivo guarda la hora de WhatsApp, y la reparación rellena la hora
 * de los mensajes en vivo heredados sin ella (dry-run primero, después la pasada real, idempotente).
 */

const T0 = new Date("2026-12-22T10:00:00Z");
const HORA = 3_600_000;
const WA = "34600000555@s.whatsapp.net";

function entranteVivo(f: ConversationFixture, providerEventId: string, horasDesdeT0: number): InboundEventV1 {
  return {
    schemaVersion: 1,
    organizationId: f.orgId,
    channelId: f.channelId,
    provider: "baileys-gateway",
    providerEventId,
    providerMessageId: providerEventId,
    externalContactId: WA,
    contactDisplayName: "Cliente vivo",
    occurredAt: new Date(T0.getTime() + horasDesdeT0 * HORA).toISOString(),
    direction: "inbound",
    content: { type: "text", text: `vivo ${providerEventId}` },
  } as InboundEventV1;
}

function historial(f: ConversationFixture, providerMessageId: string, horasDesdeT0: number): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: f.orgId,
    channelId: f.channelId,
    provider: "baileys-gateway",
    providerMessageId,
    chatJid: WA,
    chatKind: "individual",
    chatDisplayName: "Cliente vivo",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() + horasDesdeT0 * HORA).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: `historial ${providerMessageId}` },
    origin: "history",
  };
}

describe("H2 sobre la base PGlite", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let repos: ReturnType<typeof createRepositories>;
  let deps: {
    conversations: ReturnType<typeof createRepositories>["conversations"];
    messages: ReturnType<typeof createRepositories>["messages"];
    inboundEvents: ReturnType<typeof createRepositories>["inboundEvents"];
    contacts: ReturnType<typeof createRepositories>["contacts"];
    uow: ReturnType<typeof crearUnidadDeTrabajo>;
    clock: { now: () => Date };
    ids: { next: () => string };
  };

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    const ids = { next: () => randomUUID() };
    repos = createRepositories(client.db, ids);
    deps = {
      conversations: repos.conversations,
      messages: repos.messages,
      inboundEvents: repos.inboundEvents,
      contacts: repos.contacts,
      uow: crearUnidadDeTrabajo(client, ids),
      clock: { now: () => T0 },
      ids,
    };
  });

  afterEach(async () => {
    await client.close();
  });

  async function conversacion() {
    const conv = await deps.conversations.findByChannelIdentity(f.channelId, channelIdentityId(f.orgId, WA));
    if (!conv) throw new Error("conversación inexistente");
    return conv;
  }

  it("la ingesta en vivo guarda la hora de WhatsApp en occurred_at y en la hora del último mensaje", async () => {
    const r = await ingestInbound(
      { event: entranteVivo(f, "wa-vivo-1", -2), organizationId: f.orgId, channelId: f.channelId, signatureVerified: true },
      deps,
    );
    if (!r.ok) throw new Error(r.error.code);
    const conv = await conversacion();
    const mensajes = await deps.messages.findByConversation(conv.id, f.orgId);
    expect(mensajes[0]!.occurredAt).toEqual(new Date(T0.getTime() - 2 * HORA));
    expect((await deps.conversations.findById(conv.id, f.orgId))!.lastMessageAt).toEqual(new Date(T0.getTime() - 2 * HORA));
  });

  it("la lectura de la marca devuelve la hora del evento guardado, solo de su organización", async () => {
    await ingestInbound(
      { event: entranteVivo(f, "wa-vivo-2", -2), organizationId: f.orgId, channelId: f.channelId, signatureVerified: true },
      deps,
    );
    const marcas = await deps.inboundEvents.marcasDeOcurrencia(f.orgId, ["wa-vivo-2", "no-existe"]);
    expect([...marcas.keys()]).toEqual(["wa-vivo-2"]);
    expect(marcas.get("wa-vivo-2")).toEqual(new Date(T0.getTime() - 2 * HORA));
    const otraOrg = await deps.inboundEvents.marcasDeOcurrencia(randomUUID(), ["wa-vivo-2"]);
    expect(otraOrg.size).toBe(0);
  });

  it("la reparación rellena occurred_at de un mensaje en vivo heredado: dry-run no escribe, la pasada real corrige y la segunda no cambia nada", async () => {
    await ingestHistoryEvent({ event: historial(f, "h-1", -1), organizationId: f.orgId, channelId: f.channelId, signatureVerified: true }, deps);
    await ingestInbound(
      { event: entranteVivo(f, "wa-heredado", -2), organizationId: f.orgId, channelId: f.channelId, signatureVerified: true },
      deps,
    );
    const conv = await conversacion();
    // Estado heredado: el vivo sin occurred_at y la hora del último mensaje falsa (la de recepción).
    await client.db.execute(sql`update messages set occurred_at = null where client_ref = 'wa-heredado'`);
    await client.db.execute(sql`update conversations set last_message_at = ${T0.toISOString()}::timestamptz where id = ${conv.id}`);

    const simulada = await repararOrdenHistorialEnBase(client, { dryRun: true });
    expect(simulada.reparacion[0]).toMatchObject({ occurredAtRellenados: 1, chatsCorregidos: 1 });
    expect((await deps.conversations.findById(conv.id, f.orgId))!.lastMessageAt).toEqual(T0);
    const sinEscribir = await client.db.execute(sql`select count(*)::int as n from messages where client_ref = 'wa-heredado' and occurred_at is null`);
    expect(filas(sinEscribir)[0]).toEqual({ n: 1 });

    const real = await repararOrdenHistorialEnBase(client, { dryRun: false });
    expect(real.reparacion[0]).toMatchObject({ occurredAtRellenados: 1, chatsCorregidos: 1, lastMessageAtCorregidos: 1, fallidos: 0 });
    const mensajes = await deps.messages.findByConversation(conv.id, f.orgId);
    expect(mensajes.find((m) => m.clientRef === "wa-heredado")!.occurredAt).toEqual(new Date(T0.getTime() - 2 * HORA));
    // El vivo (T0 - 2 h) va antes que el de historial (T0 - 1 h).
    expect(mensajes.map((m) => m.providerMessageId)).toEqual(["wa-heredado", "h-1"]);
    expect((await deps.conversations.findById(conv.id, f.orgId))!.lastMessageAt).toEqual(new Date(T0.getTime() - HORA));
    const inv = await medirInvariantesHistorial(client.db);
    expect(inv.chatsUltimoMensajeDistinto).toBe(0);
    expect(inv.inversiones).toBe(0);

    const segunda = await repararOrdenHistorialEnBase(client, { dryRun: false });
    expect(segunda.reparacion[0]).toMatchObject({ occurredAtRellenados: 0, chatsCorregidos: 0, fallidos: 0 });
  });
});

/** Filas de un resultado de execute (PGlite devuelve { rows }). */
function filas(res: unknown): Array<Record<string, unknown>> {
  return (Array.isArray(res) ? res : (res as { rows: Array<Record<string, unknown>> }).rows) as Array<Record<string, unknown>>;
}
