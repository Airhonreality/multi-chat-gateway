import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { HistoryEventV2 } from "@agency/contracts";
import { channelIdentityId, ingestHistoryEvent } from "@agency/core";
import { type DbClient } from "../src/connection";
import { crearUnidadDeTrabajo } from "../src/live-container";
import { medirInvariantesHistorial, type InvariantesHistorial } from "../src/invariantes-historial";
import { repararOrdenHistorialEnBase } from "../src/reparacion-orden-historial";
import { createRepositories } from "../src/repositories";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/**
 * R1 y R2 sobre una base PGlite con SQL real. La ingesta y la reparación son los casos de uso de core, con los
 * repositorios y la unidad de trabajo de db (R6). El estado heredado se fabrica con SQL de prueba, nunca en código de
 * producción.
 */

const T0 = new Date("2026-12-20T10:00:00Z");
const HORA = 3_600_000;

function historyEvent(f: ConversationFixture, chatJid: string, providerMessageId: string, horasDesdeT0: number): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: f.orgId,
    channelId: f.channelId,
    provider: "baileys-gateway",
    providerMessageId,
    chatJid,
    chatKind: "individual",
    chatDisplayName: "Cliente de orden",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() + horasDesdeT0 * HORA).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: `texto ${providerMessageId}` },
    origin: "history",
  };
}

const LOTE = [
  { pmid: "E-2", h: -1 },
  { pmid: "E-4", h: -3 },
  { pmid: "E-1", h: -5 },
  { pmid: "E-5", h: -4 },
  { pmid: "E-3", h: -3 },
];
const ORDEN_ESPERADO = ["E-1", "E-5", "E-3", "E-4", "E-2"];

describe("R2: ingesta de un lote desordenado y reparación sobre la base de prueba", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let deps: ReturnType<typeof crearDeps>;

  function crearDeps(c: DbClient) {
    const ids = { next: () => randomUUID() };
    const repos = createRepositories(c.db, ids);
    return {
      conversations: repos.conversations,
      messages: repos.messages,
      contacts: repos.contacts,
      uow: crearUnidadDeTrabajo(c, ids),
      clock: { now: () => T0 },
      ids,
    };
  }

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    deps = crearDeps(client);
  });

  afterEach(async () => {
    await client.close();
  });

  async function ingerir(event: HistoryEventV2): Promise<void> {
    const r = await ingestHistoryEvent(
      { event, organizationId: f.orgId, channelId: f.channelId, signatureVerified: true },
      deps,
    );
    if (!r.ok) throw new Error(`ingesta fallida: ${r.error.code}`);
  }

  async function chat(chatJid: string) {
    const identityId = channelIdentityId(f.orgId, chatJid);
    const conv = await deps.conversations.findByChannelIdentity(f.channelId, identityId);
    if (!conv) throw new Error("conversación inexistente");
    const mensajes = await deps.messages.findByConversation(conv.id, f.orgId);
    return { conv, mensajes };
  }

  /** Estado heredado de antes de R2: seq invertidos (en orden de llegada), lastSeq inflado y hora falsa. Solo para la prueba. */
  async function heredar(conversationId: string): Promise<void> {
    const filas = await client.db.execute(
      sql`select id::text as id, seq from messages where conversation_id = ${conversationId} order by seq`,
    );
    const rows = (Array.isArray(filas) ? filas : (filas as unknown as { rows: Array<{ id: string; seq: number }> }).rows) as Array<{
      id: string;
      seq: number;
    }>;
    const n = rows.length;
    // Dos pasadas (negativos temporales, luego definitivos) para no chocar con la unicidad de (conversación, seq).
    await client.db.execute(sql`update messages set seq = -seq where conversation_id = ${conversationId}`);
    for (let i = 0; i < n; i++) {
      const destino = n - i; // seq invertido
      await client.db.execute(sql`update messages set seq = ${destino} where id = ${rows[i]!.id}::uuid`);
    }
    await client.db.execute(
      sql`update conversations set last_seq = ${n + 5}, last_message_at = ${T0.toISOString()}::timestamptz where id = ${conversationId}`,
    );
  }

  it("(a) un lote desordenado produce seq en orden y última hora correcta, sin cerrar el lote", async () => {
    const chatJid = "34600000111@s.whatsapp.net";
    for (const { pmid, h } of LOTE) await ingerir(historyEvent(f, chatJid, pmid, h));

    const { conv, mensajes } = await chat(chatJid);
    expect(mensajes.map((m) => m.providerMessageId)).toEqual(ORDEN_ESPERADO);
    expect(mensajes.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(conv.lastSeq).toBe(5);
    expect(conv.lastMessageAt).toEqual(new Date(T0.getTime() - HORA)); // máximo occurredAt: E-2

    const inv = await medirInvariantesHistorial(client.db);
    expect(inv.inversiones).toBe(0);
    expect(inv.mensajesFueraDePosicion).toBe(0);
    expect(inv.chatsSecuenciaRota).toBe(0);
  });

  it("(b) la reparación es idempotente: la simulación no escribe, la pasada corrige y la segunda no cambia nada", async () => {
    const chatJid = "34600000222@s.whatsapp.net";
    for (const { pmid, h } of LOTE) await ingerir(historyEvent(f, chatJid, pmid, h));
    const { conv } = await chat(chatJid);
    await heredar(conv.id);

    const antesSimulacion = await medirInvariantesHistorial(client.db);
    expect(antesSimulacion.inversiones).toBeGreaterThan(0);

    const simulada = await repararOrdenHistorialEnBase(client, { dryRun: true });
    expect(simulada.reparacion[0]).toMatchObject({ chatsCorregidos: 1, lastSeqCorregidos: 1, lastMessageAtCorregidos: 1 });
    expect(await medirInvariantesHistorial(client.db)).toEqual(antesSimulacion); // dry-run no escribe

    const real = await repararOrdenHistorialEnBase(client, { dryRun: false });
    expect(real.reparacion[0]).toMatchObject({ chatsCorregidos: 1, lastSeqCorregidos: 1, lastMessageAtCorregidos: 1 });
    expect(real.antes).toEqual(antesSimulacion);
    const tras = await medirInvariantesHistorial(client.db);
    expect(real.despues).toEqual(tras);
    expect(tras.inversiones).toBe(0);
    expect(tras.chatsSinUltimoMensajeNulo).toBe(0);
    expect(tras.chatsUltimoMensajeDistinto).toBe(0);
    expect(tras.chatsSecuenciaRota).toBe(0);
    expect((await chat(chatJid)).mensajes.map((m) => m.providerMessageId)).toEqual(ORDEN_ESPERADO);

    const segunda = await repararOrdenHistorialEnBase(client, { dryRun: false });
    expect(segunda.reparacion[0]).toMatchObject({
      chatsCorregidos: 0,
      mensajesRenumerados: 0,
      lastSeqCorregidos: 0,
      lastMessageAtCorregidos: 0,
      fallidos: 0,
    });
    expect(await medirInvariantesHistorial(client.db)).toEqual(tras);
  });

  it("(c) invariantes R1 y R2 sobre dos chats, un duplicado y un chat heredado: 0 tras la ingesta y tras la reparación", async () => {
    const chatA = "34600000333@s.whatsapp.net";
    const chatB = "34600000444@s.whatsapp.net";
    for (const { pmid, h } of LOTE) await ingerir(historyEvent(f, chatA, pmid, h));
    // Duplicado: el mismo providerMessageId dos veces no crea un mensaje nuevo.
    await ingerir(historyEvent(f, chatA, "E-3", -3));
    await ingerir(historyEvent(f, chatB, "B-1", -6));
    await ingerir(historyEvent(f, chatB, "B-2", -2));

    const trasIngesta: InvariantesHistorial = await medirInvariantesHistorial(client.db);
    expect(trasIngesta.chats).toBe(3); // dos chats del historial y la conversación de la fixture
    expect(trasIngesta.chatsConMensajes).toBe(2);
    expect(trasIngesta.mensajes).toBe(7);
    expect(trasIngesta.duplicadosProviderMessageId).toBe(0); // R1
    expect(trasIngesta.chatsSinUltimoMensajeNulo).toBe(0); // R2
    expect(trasIngesta.chatsUltimoMensajeDistinto).toBe(0);
    expect(trasIngesta.inversiones).toBe(0);
    expect(trasIngesta.mensajesFueraDePosicion).toBe(0);
    expect(trasIngesta.chatsSecuenciaRota).toBe(0);

    // Un chat heredado (orden e última hora rotos) y la reparación, dos veces.
    await heredar((await chat(chatA)).conv.id);
    expect((await medirInvariantesHistorial(client.db)).chatsSecuenciaRota).toBe(1);
    await repararOrdenHistorialEnBase(client, { dryRun: false });
    await repararOrdenHistorialEnBase(client, { dryRun: false });
    const tras = await medirInvariantesHistorial(client.db);
    expect(tras.duplicadosProviderMessageId).toBe(0);
    expect(tras.chatsSinUltimoMensajeNulo).toBe(0);
    expect(tras.chatsUltimoMensajeDistinto).toBe(0);
    expect(tras.inversiones).toBe(0);
    expect(tras.mensajesFueraDePosicion).toBe(0);
    expect(tras.chatsSecuenciaRota).toBe(0);
  });
});
