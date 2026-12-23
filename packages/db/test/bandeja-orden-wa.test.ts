import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { channelIdentityId, compararBandeja, conversationSortAt } from "@agency/core";
import { type DbClient } from "../src/connection";
import * as schema from "../src/schema";
import { createRepositories } from "../src/repositories";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/*
 * Orden de la bandeja por la hora de WhatsApp (wa_conversation_timestamp, H5). Con esa hora, el chat se ordena por ella;
 * sin ella, por last_message_at, como antes (coalesce). Los fijados siguen primero y el desempate es id desc.
 * Caso que motiva el cambio: un chat con mensajes que faltan en la base no debe quedar lejos de su posición en WhatsApp.
 */

const T0 = new Date("2026-12-22T10:00:00Z");
const HORA = 3_600_000;
const DIA = 24 * HORA;

const iso = (ms: number) => new Date(ms).toISOString();

describe("bandeja: orden por la hora de WhatsApp (H5)", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let repos: ReturnType<typeof createRepositories>;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    repos = createRepositories(client.db, { next: () => randomUUID() });
    // La conversación de createConversation no tiene mensajes ni horas: la apartamos del orden de estas pruebas.
    await client.db.execute(sql`update conversations set archived = true where id = ${f.conversationId}`);
  });

  afterEach(async () => {
    await client.close();
  });

  /** Conversación nueva sin mensajes, con las horas indicadas (ms desde T0; null = sin valor). */
  async function crearChat(
    nombre: string,
    h: { lastMessageAt?: number | null; waConversationAt?: number | null; pinnedAt?: number | null },
  ): Promise<string> {
    const externalId = `+3461${randomUUID().replace(/\D/g, "").slice(0, 7)}`;
    const [contact] = await client.db
      .insert(schema.contacts)
      .values({ organizationId: f.orgId, displayName: nombre })
      .returning({ id: schema.contacts.id });
    const [conv] = await client.db
      .insert(schema.conversations)
      .values({
        organizationId: f.orgId,
        channelId: f.channelId,
        contactId: contact!.id,
        identityId: channelIdentityId(f.orgId, externalId),
        automode: "AI_ON",
        version: 0,
        createdAt: new Date(T0.getTime() - 30 * DIA),
      })
      .returning({ id: schema.conversations.id });
    const id = conv!.id;
    const lm = h.lastMessageAt === undefined || h.lastMessageAt === null ? null : iso(T0.getTime() + h.lastMessageAt);
    const wa = h.waConversationAt === undefined || h.waConversationAt === null ? null : iso(T0.getTime() + h.waConversationAt);
    const pin = h.pinnedAt === undefined || h.pinnedAt === null ? null : iso(T0.getTime() + h.pinnedAt);
    await client.db.execute(sql`
      update conversations
         set last_message_at = ${lm}::timestamptz,
             wa_conversation_timestamp = ${wa}::timestamptz,
             pinned_at = ${pin}::timestamptz
       where id = ${id}`);
    return id;
  }

  async function bandeja(): Promise<string[]> {
    return (await repos.conversations.listBandeja(f.orgId)).map((c) => c.id);
  }

  it("un chat con last_message_at antiguo y hora de WhatsApp reciente sale antes que uno con last_message_at reciente y hora de WhatsApp antigua", async () => {
    // Caso Jair Carpintería: la base tiene su último mensaje del 10 dic; WhatsApp, actividad del 18 dic.
    const jair = await crearChat("Jair Carpintería", { lastMessageAt: -12 * DIA, waConversationAt: -4 * DIA });
    const otro = await crearChat("Otro", { lastMessageAt: -1 * HORA, waConversationAt: -20 * DIA });
    expect(await bandeja()).toEqual([jair, otro]);
  });

  it("los fijados siguen primero, aunque su hora de WhatsApp sea antigua", async () => {
    const fijado = await crearChat("Fijado", { lastMessageAt: -9 * DIA, waConversationAt: -9 * DIA, pinnedAt: -30 * DIA });
    const reciente = await crearChat("Reciente", { lastMessageAt: -1 * HORA, waConversationAt: -1 * HORA });
    expect(await bandeja()).toEqual([fijado, reciente]);
  });

  it("sin hora de WhatsApp usa last_message_at, como antes", async () => {
    const viejo = await crearChat("Viejo", { lastMessageAt: -5 * HORA, waConversationAt: null });
    const nuevo = await crearChat("Nuevo", { lastMessageAt: -1 * HORA, waConversationAt: null });
    expect(await bandeja()).toEqual([nuevo, viejo]);
  });

  it("sin hora de WhatsApp ni último mensaje usa la creación", async () => {
    const sinMensajes = await crearChat("Sin mensajes", { lastMessageAt: null, waConversationAt: null });
    const conMensaje = await crearChat("Con mensaje", { lastMessageAt: -40 * DIA, waConversationAt: null });
    // createdAt = T0 - 30 días para todos: 'Con mensaje' (-40 d) queda por detrás de la creación (-30 d).
    expect(await bandeja()).toEqual([sinMensajes, conMensaje]);
  });

  it("a igual clave de orden, id desc", async () => {
    const a = await crearChat("A", { lastMessageAt: -2 * HORA, waConversationAt: -1 * HORA });
    const b = await crearChat("B", { lastMessageAt: -3 * HORA, waConversationAt: -1 * HORA });
    const esperado = [a, b].sort((x, y) => (x < y ? 1 : -1));
    expect(await bandeja()).toEqual(esperado);
  });

  it("un chat archivado sale de la bandeja aunque tenga la hora de WhatsApp más reciente", async () => {
    const id = await crearChat("Archivado", { lastMessageAt: -1 * HORA, waConversationAt: -1 * HORA });
    await client.db.execute(sql`update conversations set archived = true where id = ${id}`);
    const visible = await crearChat("Visible", { lastMessageAt: -2 * HORA, waConversationAt: -2 * HORA });
    expect(await bandeja()).toEqual([visible]);
  });

  it("la paginación por keyset usa la misma clave que la consulta: dos páginas de 2 dan el mismo orden que el listado completo", async () => {
    await crearChat("Jair", { lastMessageAt: -12 * DIA, waConversationAt: -4 * DIA });
    await crearChat("Otro", { lastMessageAt: -1 * HORA, waConversationAt: -20 * DIA });
    await crearChat("Otro2", { lastMessageAt: -2 * HORA, waConversationAt: -21 * DIA });
    const completo = (await repos.conversations.listByOrganization(f.orgId)).map((c) => c.id);
    const p1 = await repos.conversations.listByOrganization(f.orgId, { limit: 2 });
    const ultimo = p1[p1.length - 1]!;
    const p2 = await repos.conversations.listByOrganization(f.orgId, {
      limit: 2,
      after: { sortAt: conversationSortAt(ultimo), id: ultimo.id },
    });
    expect([...p1, ...p2].map((c) => c.id)).toEqual(completo);
  });

  it("el orden de la consulta coincide con compararBandeja (la misma regla en JS y en SQL)", async () => {
    await crearChat("Jair", { lastMessageAt: -12 * DIA, waConversationAt: -4 * DIA });
    await crearChat("Fijado", { lastMessageAt: -9 * DIA, pinnedAt: -30 * DIA });
    await crearChat("Solo último", { lastMessageAt: -3 * HORA });
    await crearChat("Solo WhatsApp", { waConversationAt: -2 * HORA });
    const filas = await repos.conversations.listBandeja(f.orgId);
    expect(filas.map((c) => c.id)).toEqual([...filas].sort(compararBandeja).map((c) => c.id));
  });
});
