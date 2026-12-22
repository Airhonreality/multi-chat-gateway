import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { HistoryEventV2 } from "@agency/contracts";
import { channelIdentityId, ingestHistoryEvent } from "@agency/core";
import { type DbClient } from "../src/connection";
import { crearUnidadDeTrabajo } from "../src/live-container";
import { repararOrdenHistorialEnBase } from "../src/reparacion-orden-historial";
import { createRepositories } from "../src/repositories";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/*
 * H1 sobre una base PGlite con SQL real. Un chat de solo avisos de sistema no aparece en la bandeja (y no se borra), su
 * última actividad no cuenta los avisos, y la reparación recalcula esa hora. Un aviso de un chat sin conversación no
 * crea la conversación.
 */

const T0 = new Date("2026-12-22T10:00:00Z");
const HORA = 3_600_000;
const JID_SOLO_AVISOS = "34600000601@s.whatsapp.net";
const JID_MIXTO = "34600000602@s.whatsapp.net";
const JID_NUEVO_SOLO_AVISO = "34600000603@s.whatsapp.net";

function evento(f: ConversationFixture, chatJid: string, providerMessageId: string, horasDesdeT0: number, content: HistoryEventV2["content"]): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: f.orgId,
    channelId: f.channelId,
    provider: "baileys-gateway",
    providerMessageId,
    chatJid,
    chatKind: "individual",
    chatDisplayName: "Chat H1",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() + horasDesdeT0 * HORA).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content,
    origin: "history",
  };
}

const texto = (t: string): HistoryEventV2["content"] => ({ type: "text", text: t });
const aviso = (t: string): HistoryEventV2["content"] => ({ type: "system", text: `Aviso de sistema (${t})` });

describe("H1 sobre la base PGlite", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let repos: ReturnType<typeof createRepositories>;
  let deps: {
    conversations: ReturnType<typeof createRepositories>["conversations"];
    messages: ReturnType<typeof createRepositories>["messages"];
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
      contacts: repos.contacts,
      uow: crearUnidadDeTrabajo(client, ids),
      clock: { now: () => T0 },
      ids,
    };
  });

  afterEach(async () => {
    await client.close();
  });

  async function ingerir(event: HistoryEventV2) {
    const r = await ingestHistoryEvent({ event, organizationId: f.orgId, channelId: f.channelId, signatureVerified: true }, deps);
    if (!r.ok) throw new Error(`ingesta fallida: ${r.error.code}`);
    return r.value;
  }

  async function idDeChat(chatJid: string): Promise<string | null> {
    const conv = await deps.conversations.findByChannelIdentity(f.channelId, channelIdentityId(f.orgId, chatJid));
    return conv?.id ?? null;
  }

  async function filasConversaciones(): Promise<number> {
    const res = await client.db.execute(sql`select count(*)::int as n from conversations where organization_id = ${f.orgId}`);
    return (Array.isArray(res) ? res : (res as { rows: Array<{ n: number }> }).rows)[0]!.n;
  }

  /** Chat de solo avisos (estado heredado de antes de H1): su único mensaje queda como aviso y la hora falsa lo cuenta. */
  async function prepararChatSoloAvisos(): Promise<string> {
    await ingerir(evento(f, JID_SOLO_AVISOS, "solo-txt", -5, texto("hace tiempo")));
    const id = (await idDeChat(JID_SOLO_AVISOS))!;
    await client.db.execute(sql`update messages set content_type = 'system' where provider_message_id = 'solo-txt'`);
    await client.db.execute(sql`update conversations set last_message_at = ${new Date(T0.getTime() - HORA).toISOString()}::timestamptz where id = ${id}`);
    return id;
  }

  it("la bandeja oculta el chat de solo avisos, pero el listado completo lo conserva (no se borra nada)", async () => {
    const soloAvisos = await prepararChatSoloAvisos();
    await ingerir(evento(f, JID_MIXTO, "mixto-txt", -4, texto("hola")));
    const mixto = (await idDeChat(JID_MIXTO))!;

    const bandeja = (await deps.conversations.listBandeja(f.orgId)).map((c) => c.id);
    expect(bandeja).not.toContain(soloAvisos);
    expect(bandeja).toContain(mixto);
    expect(bandeja).toContain(f.conversationId); // sin ningún mensaje: sigue visible

    const todas = (await deps.conversations.listByOrganization(f.orgId)).map((c) => c.id);
    expect(todas).toContain(soloAvisos);
    expect(await filasConversaciones()).toBe(3);
  });

  it("un aviso posterior en un chat con mensajes reales no mueve su última actividad", async () => {
    await ingerir(evento(f, JID_MIXTO, "mixto-txt", -4, texto("hola")));
    await ingerir(evento(f, JID_MIXTO, "mixto-aviso", -1, aviso("e2e_encrypted_now")));
    const id = (await idDeChat(JID_MIXTO))!;
    expect((await deps.conversations.findById(id, f.orgId))!.lastMessageAt).toEqual(new Date(T0.getTime() - 4 * HORA));
    const mensajes = await deps.messages.findByConversation(id, f.orgId);
    expect(mensajes.map((m) => m.contentType)).toEqual(["text", "system"]);
  });

  it("un aviso de un chat sin conversación no crea la conversación en la base", async () => {
    const r = await ingerir(evento(f, JID_NUEVO_SOLO_AVISO, "nuevo-aviso", -2, aviso("change_username")));
    expect(r).toMatchObject({ skipped: "aviso_sin_conversacion", conversationId: null });
    expect(await idDeChat(JID_NUEVO_SOLO_AVISO)).toBeNull();
    expect(await filasConversaciones()).toBe(1);
  });

  it("la reparación recalcula la última actividad del chat de solo avisos (la deja vacía) y no borra filas; la segunda pasada no cambia nada", async () => {
    const soloAvisos = await prepararChatSoloAvisos();
    await ingerir(evento(f, JID_MIXTO, "mixto-txt", -4, texto("hola")));
    const mixto = (await idDeChat(JID_MIXTO))!;

    const simulada = await repararOrdenHistorialEnBase(client, { dryRun: true });
    expect(simulada.reparacion[0]).toMatchObject({ lastMessageAtCorregidos: 1 });
    expect((await deps.conversations.findById(soloAvisos, f.orgId))!.lastMessageAt).not.toBeNull(); // dry-run no escribe

    const real = await repararOrdenHistorialEnBase(client, { dryRun: false });
    expect(real.reparacion[0]).toMatchObject({ lastMessageAtCorregidos: 1, fallidos: 0 });
    expect((await deps.conversations.findById(soloAvisos, f.orgId))!.lastMessageAt).toBeNull();
    expect((await deps.conversations.findById(mixto, f.orgId))!.lastMessageAt).toEqual(new Date(T0.getTime() - 4 * HORA));
    expect(await filasConversaciones()).toBe(3);
    const bandeja = (await deps.conversations.listBandeja(f.orgId)).map((c) => c.id);
    expect(bandeja).not.toContain(soloAvisos);

    const segunda = await repararOrdenHistorialEnBase(client, { dryRun: false });
    expect(segunda.reparacion[0]).toMatchObject({ chatsCorregidos: 0, lastMessageAtCorregidos: 0, fallidos: 0 });
  });
});
