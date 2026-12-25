import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { type DbClient, withTenant } from "../src/connection";
import { DrizzleHistoryRepository, type HistoryMessageInput } from "../src/history-repo";
import { crearUnidadDeTrabajo } from "../src/live-container";
import { channelIdentityId, registrarEstadosImportacion, type EstadoImportacionChat } from "@agency/core";
import * as schema from "../src/schema";
import { createConversation, type ConversationFixture } from "./helpers";

/*
 * Contrato del repositorio de historial, compartido por PGlite (history-repo.test.ts) y por
 * Postgres real (history-repo.pg.test.ts). Las mismas aserciones en ambos drivers validan que el
 * SQL es portable entre PGlite y Neon.
 */

export interface HistoryContractEnv {
  client: DbClient;
  /** Libera la base de la prueba (cierra la conexión y, si procede, borra la base temporal). */
  dispose: () => Promise<void>;
}

export interface HistoryContractOptions {
  /** Abre una base migrada desde cero, aislada para cada prueba. */
  open: () => Promise<HistoryContractEnv>;
}

const T1 = new Date("2024-01-01T10:00:00Z");
const T2 = new Date("2024-01-02T10:00:00Z");
const T3 = new Date("2024-01-03T10:00:00Z");

function historyInput(f: ConversationFixture, providerMessageId: string, occurredAt: Date, text = "hola"): HistoryMessageInput {
  return {
    organizationId: f.orgId,
    channelId: f.channelId,
    conversationId: f.conversationId,
    providerMessageId,
    direction: "inbound",
    authorType: "contact",
    contentType: "text",
    body: text,
    content: { type: "text", text },
    occurredAt,
    quotedProviderMessageId: null,
    senderJid: null,
    senderDisplayName: null,
  };
}

/** Estados de importación por chat a través del caso de uso de core (R6): la misma ruta que usa la API del gateway. */
async function estadosChats(
  env: HistoryContractEnv,
  organizationId: string,
  channelId: string,
  estados: Array<{ chatJid: string; state: EstadoImportacionChat }>,
): Promise<Array<{ chatJid: string; updated: boolean }>> {
  const r = await registrarEstadosImportacion({ organizationId, channelId, estados }, { uow: crearUnidadDeTrabajo(env.client) });
  if (!r.ok) throw new Error(r.error.code);
  return r.value.resultados;
}

async function estadoChat(
  env: HistoryContractEnv,
  organizationId: string,
  channelId: string,
  chatJid: string,
  state: EstadoImportacionChat,
): Promise<boolean> {
  return (await estadosChats(env, organizationId, channelId, [{ chatJid, state }]))[0]?.updated ?? false;
}

export function historyRepositoryContract(label: string, opts: HistoryContractOptions): void {
  describe(label, () => {
    async function setup() {
      const env = await opts.open();
      const f = await createConversation(env.client);
      const repo = new DrizzleHistoryRepository(env.client.db);
      return { env, f, repo, db: env.client.db };
    }

    it("upsert de historial es idempotente: un segundo intento no crea ni cambia nada", async () => {
      const { env, f, repo, db } = await setup();
      try {
        const first = await repo.upsertHistoryMessage(historyInput(f, "WA-1", T1));
        const second = await repo.upsertHistoryMessage(historyInput(f, "WA-1", T1, "otro texto"));
        expect(first.inserted).toBe(true);
        expect(second).toEqual({ id: first.id, seq: first.seq, inserted: false });

        const rows = await db.select().from(schema.messages).where(eq(schema.messages.providerMessageId, "WA-1"));
        expect(rows).toHaveLength(1);
        expect(rows[0]!.body).toBe("hola");
        expect(rows[0]!.origin).toBe("history");
        const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, f.conversationId));
        expect(Number(conv!.lastSeq)).toBe(1);
      } finally {
        await env.dispose();
      }
    });

    it("dedupe entre historial y tiempo real: el índice (canal, id de WhatsApp) rechaza un duplicado", async () => {
      const { env, f, repo, db } = await setup();
      try {
        await repo.upsertHistoryMessage(historyInput(f, "WA-2", T1));
        await expect(
          db.insert(schema.messages).values({
            organizationId: f.orgId,
            conversationId: f.conversationId,
            channelId: f.channelId,
            seq: 99,
            direction: "inbound",
            authorType: "contact",
            contentType: "text",
            content: {},
            status: "received",
            providerMessageId: "WA-2",
            clientRef: "otra-referencia",
          }),
        ).rejects.toThrow();
        const found = await repo.findMessageByProviderId(f.orgId, f.channelId, "WA-2");
        expect(found?.origin).toBe("history");
        expect(await repo.findMessageByProviderId(f.orgId, f.channelId, "WA-NO")).toBeNull();
      } finally {
        await env.dispose();
      }
    });

    it("ediciones: una edición reciente se aplica y una anterior se ignora", async () => {
      const { env, f, repo, db } = await setup();
      try {
        await repo.upsertHistoryMessage(historyInput(f, "WA-3", T1, "original"));
        const edit = (at: Date, text: string) => ({
          kind: "edit" as const,
          editedAt: at,
          contentType: "text" as const,
          body: text,
          content: { type: "text", text },
        });
        expect(await repo.updateMessageEditDelete(f.orgId, f.channelId, "WA-3", edit(T2, "editado"))).toBe("applied");
        expect(await repo.updateMessageEditDelete(f.orgId, f.channelId, "WA-3", edit(T1, "viejo"))).toBe("ignored");

        const [row] = await db.select().from(schema.messages).where(eq(schema.messages.providerMessageId, "WA-3"));
        expect(row!.body).toBe("editado");
        expect(row!.editedAt?.toISOString()).toBe(T2.toISOString());
        const count = await db.select().from(schema.messages).where(eq(schema.messages.conversationId, f.conversationId));
        expect(count).toHaveLength(1);
      } finally {
        await env.dispose();
      }
    });

    it("eliminaciones: vacían el contenido, no crean mensaje y bloquean ediciones posteriores", async () => {
      const { env, f, repo, db } = await setup();
      try {
        await repo.upsertHistoryMessage(historyInput(f, "WA-4", T1, "secreto"));
        expect(await repo.updateMessageEditDelete(f.orgId, f.channelId, "WA-4", { kind: "delete", deletedAt: T2 })).toBe("applied");
        expect(await repo.updateMessageEditDelete(f.orgId, f.channelId, "WA-4", { kind: "delete", deletedAt: T2 })).toBe("ignored");
        expect(
          await repo.updateMessageEditDelete(f.orgId, f.channelId, "WA-4", {
            kind: "edit",
            editedAt: T3,
            contentType: "text",
            body: "tarde",
            content: { type: "text", text: "tarde" },
          }),
        ).toBe("ignored");
        expect(await repo.updateMessageEditDelete(f.orgId, f.channelId, "WA-NO", { kind: "delete", deletedAt: T2 })).toBe("not_found");

        const [row] = await db.select().from(schema.messages).where(eq(schema.messages.providerMessageId, "WA-4"));
        expect(row!.body).toBeNull();
        expect(row!.content).toEqual({});
        expect(row!.deletedAt?.toISOString()).toBe(T2.toISOString());
      } finally {
        await env.dispose();
      }
    });

    it("reasignación de seq: el orden queda cronológico aunque la carga llegue desordenada", async () => {
      const { env, f, repo, db } = await setup();
      try {
        // Mensaje de tiempo real anterior a la carga (created_at antiguo, seq 1).
        await db.insert(schema.messages).values({
          organizationId: f.orgId,
          conversationId: f.conversationId,
          channelId: f.channelId,
          seq: 1,
          direction: "inbound",
          authorType: "contact",
          contentType: "text",
          body: "tiempo real",
          content: { type: "text", text: "tiempo real" },
          status: "received",
          clientRef: "rt-1",
          createdAt: new Date("2001-01-01T00:00:00Z"),
        });
        await db.update(schema.conversations).set({ lastSeq: 1 }).where(eq(schema.conversations.id, f.conversationId));

        // La carga llega en orden T3, T1, T2.
        await repo.upsertHistoryMessage(historyInput(f, "WA-T3", T3, "tres"));
        await repo.upsertHistoryMessage(historyInput(f, "WA-T1", T1, "uno"));
        await repo.upsertHistoryMessage(historyInput(f, "WA-T2", T2, "dos"));

        const before = await db.select().from(schema.messages).where(eq(schema.messages.conversationId, f.conversationId));
        expect(before.find((m) => m.providerMessageId === "WA-T3")!.seq).toBe(2);

        const result = await repo.reassignSequence(f.orgId, f.conversationId);
        expect(result).toEqual({ messages: 4, lastSeq: 4 });

        const ordered = await db
          .select({ text: schema.messages.body, seq: schema.messages.seq })
          .from(schema.messages)
          .where(eq(schema.messages.conversationId, f.conversationId))
          .orderBy(schema.messages.seq);
        expect(ordered.map((m) => m.text)).toEqual(["tiempo real", "uno", "dos", "tres"]);
        expect(ordered.map((m) => Number(m.seq))).toEqual([1, 2, 3, 4]);

        const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, f.conversationId));
        expect(Number(conv!.lastSeq)).toBe(4);
        // Tras reasignar, la siguiente carga continúa en 5.
        const next = await repo.upsertHistoryMessage(historyInput(f, "WA-T4", new Date("2024-01-04T00:00:00Z")));
        expect(next.seq).toBe(5);
      } finally {
        await env.dispose();
      }
    });

    it("la carga de historial no toca la bandeja: unread_count y automode sin cambios", async () => {
      const { env, f, repo, db } = await setup();
      try {
        await repo.upsertHistoryMessage(historyInput(f, "WA-5", T1));
        const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, f.conversationId));
        expect(conv!.unreadCount).toBe(0);
        expect(conv!.automode).toBe("AI_ON");
      } finally {
        await env.dispose();
      }
    });

    it("un aviso de sistema no avanza last_message_at en upsertHistoryMessage (D156); un mensaje normal sí", async () => {
      const { env, f, repo, db } = await setup();
      const ultimaHora = async () =>
        (await db.select().from(schema.conversations).where(eq(schema.conversations.id, f.conversationId)))[0]!.lastMessageAt;
      const aviso = (providerMessageId: string, occurredAt: Date) => ({
        ...historyInput(f, providerMessageId, occurredAt, "aviso"),
        contentType: "system" as const,
        content: { type: "system", text: "aviso" },
      });
      try {
        // Un aviso solo: la línea de tiempo lo guarda, pero la conversación sigue sin último mensaje.
        const sistema = await repo.upsertHistoryMessage(aviso("SYS-1", T3));
        expect(sistema.inserted).toBe(true);
        expect(await ultimaHora()).toBeNull();

        // Un mensaje normal sí fija la hora.
        await repo.upsertHistoryMessage(historyInput(f, "NORM-1", T1));
        expect(await ultimaHora()).toEqual(T1);

        // Un aviso posterior no la adelanta.
        await repo.upsertHistoryMessage(aviso("SYS-2", T3));
        expect(await ultimaHora()).toEqual(T1);

        // Los avisos siguen en la línea de tiempo con su seq (H1: no se quitan del chat).
        const filas = await db.select().from(schema.messages).where(eq(schema.messages.conversationId, f.conversationId));
        expect(filas.filter((m) => m.contentType === "system")).toHaveLength(2);
      } finally {
        await env.dispose();
      }
    });

    it("ensureConversation es idempotente y actualiza el nombre del chat", async () => {
      const { env, f, repo } = await setup();
      try {
        const base = {
          organizationId: f.orgId,
          channelId: f.channelId,
          identityId: randomUUID(),
          contactId: null,
          chatJid: "34600000000@s.whatsapp.net",
          chatKind: "individual" as const,
          chatDisplayName: null,
        };
        const a = await repo.ensureConversation(base);
        const b = await repo.ensureConversation({ ...base, chatDisplayName: "Ana" });
        expect(a.created).toBe(true);
        expect(b).toEqual({ id: a.id, created: false });
        const rows = await repo.listHistoryConversations(f.orgId, f.channelId);
        expect(rows.map((r) => [r.id, r.chatDisplayName, r.chatKind])).toEqual([[a.id, "Ana", "individual"]]);
      } finally {
        await env.dispose();
      }
    });

    it("verificación de reconciliación: anclas presentes, recuento y chat inexistente (solo lectura)", async () => {
      const { env, f, repo } = await setup();
      try {
        const conv = await repo.ensureConversation({
          organizationId: f.orgId,
          channelId: f.channelId,
          identityId: randomUUID(),
          contactId: null,
          chatJid: "verif@s.whatsapp.net",
          chatKind: "individual",
          chatDisplayName: "Verif",
        });
        await repo.upsertHistoryMessage({ ...historyInput(f, "V-1", T1), conversationId: conv.id });
        await repo.upsertHistoryMessage({ ...historyInput(f, "V-2", T2), conversationId: conv.id });
        const results = await repo.verifyChatsForGateway(f.orgId, f.channelId, [
          { chatJid: "verif@s.whatsapp.net", oldestProviderId: "V-1", newestProviderId: "V-2" },
          { chatJid: "verif@s.whatsapp.net", oldestProviderId: "V-1", newestProviderId: "V-9" },
          { chatJid: "ausente@s.whatsapp.net", oldestProviderId: "V-1", newestProviderId: "V-2" },
        ]);
        expect(results).toEqual([
          { chatJid: "verif@s.whatsapp.net", conversationFound: true, messageCount: 2, oldestFound: true, newestFound: true },
          { chatJid: "verif@s.whatsapp.net", conversationFound: true, messageCount: 2, oldestFound: true, newestFound: false },
          { chatJid: "ausente@s.whatsapp.net", conversationFound: false, messageCount: 0, oldestFound: false, newestFound: false },
        ]);
      } finally {
        await env.dispose();
      }
    });

    it("verificación de reconciliación: un @lid con alias guardado se verifica en la conversación de su número", async () => {
      const { env, f, repo, db } = await setup();
      try {
        // Contacto con número. El gateway vio su @lid y el chat se enrutó a la conversación del número (como en la ingesta).
        const [contacto] = await db
          .insert(schema.contacts)
          .values({ organizationId: f.orgId, displayName: "Alias", phoneE164: "+573000000002" })
          .returning({ id: schema.contacts.id });
        const lid = "100200300400@lid";
        await db
          .insert(schema.contactIdentities)
          .values({ organizationId: f.orgId, contactId: contacto!.id, channelId: f.channelId, externalId: lid });
        const conv = await repo.ensureConversation({
          organizationId: f.orgId,
          channelId: f.channelId,
          identityId: randomUUID(),
          contactId: contacto!.id,
          chatJid: "573000000002@s.whatsapp.net",
          chatKind: "individual",
          chatDisplayName: "Alias",
        });
        await repo.upsertHistoryMessage({ ...historyInput(f, "L-1", T1), conversationId: conv.id });
        await repo.upsertHistoryMessage({ ...historyInput(f, "L-2", T2), conversationId: conv.id });
        const results = await repo.verifyChatsForGateway(f.orgId, f.channelId, [
          { chatJid: lid, oldestProviderId: "L-1", newestProviderId: "L-2" },
        ]);
        expect(results).toEqual([{ chatJid: lid, conversationFound: true, messageCount: 2, oldestFound: true, newestFound: true }]);
      } finally {
        await env.dispose();
      }
    });

    it("estado de importación por chat (JID): actualiza solo ese chat del canal y devuelve false si no existe", async () => {
      const { env, f, repo, db } = await setup();
      try {
        const conv = await repo.ensureConversation({
          organizationId: f.orgId,
          channelId: f.channelId,
          identityId: channelIdentityId(f.orgId, "estado@s.whatsapp.net"),
          contactId: null,
          chatJid: "estado@s.whatsapp.net",
          chatKind: "individual",
          chatDisplayName: "Estado",
        });
        expect(await estadoChat(env, f.orgId, f.channelId, "estado@s.whatsapp.net", "complete")).toBe(true);
        const [row] = await withTenant(db, f.orgId, (tx) =>
          tx.select({ state: schema.conversations.historyState }).from(schema.conversations).where(eq(schema.conversations.id, conv.id)),
        );
        expect(row?.state).toBe("complete");
        expect(await estadoChat(env, f.orgId, f.channelId, "ausente@s.whatsapp.net", "partial")).toBe(false);
        expect(await estadoChat(env, f.orgId, f.channelId, "estado@s.whatsapp.net", "partial")).toBe(true);
        const [after] = await withTenant(db, f.orgId, (tx) =>
          tx.select({ state: schema.conversations.historyState }).from(schema.conversations).where(eq(schema.conversations.id, conv.id)),
        );
        expect(after?.state).toBe("partial");
      } finally {
        await env.dispose();
      }
    });

    it("lote de estados de importación: un resultado por chat, en orden, y false solo para los chats sin conversación", async () => {
      const { env, f, repo, db } = await setup();
      try {
        const conv = await repo.ensureConversation({
          organizationId: f.orgId,
          channelId: f.channelId,
          identityId: channelIdentityId(f.orgId, "lote-a@s.whatsapp.net"),
          contactId: null,
          chatJid: "lote-a@s.whatsapp.net",
          chatKind: "individual",
          chatDisplayName: "Lote A",
        });
        const resultados = await estadosChats(env, f.orgId, f.channelId, [
          { chatJid: "sin-conv@s.whatsapp.net", state: "partial" },
          { chatJid: "lote-a@s.whatsapp.net", state: "complete" },
        ]);
        expect(resultados).toEqual([
          { chatJid: "sin-conv@s.whatsapp.net", updated: false },
          { chatJid: "lote-a@s.whatsapp.net", updated: true },
        ]);
        const [row] = await withTenant(db, f.orgId, (tx) =>
          tx.select({ state: schema.conversations.historyState }).from(schema.conversations).where(eq(schema.conversations.id, conv.id)),
        );
        expect(row?.state).toBe("complete");
        expect(await estadosChats(env, f.orgId, f.channelId, [])).toEqual([]);
      } finally {
        await env.dispose();
      }
    });

    it("estado de importación de un @lid con alias: actualiza la conversación de su número (mismo enrutado que la ingesta)", async () => {
      const { env, f, repo, db } = await setup();
      try {
        const [contacto] = await db
          .insert(schema.contacts)
          .values({ organizationId: f.orgId, displayName: "Alias estado", phoneE164: "+573000000003" })
          .returning({ id: schema.contacts.id });
        const lid = "100200300500@lid";
        await db
          .insert(schema.contactIdentities)
          .values({ organizationId: f.orgId, contactId: contacto!.id, channelId: f.channelId, externalId: lid });
        const conv = await repo.ensureConversation({
          organizationId: f.orgId,
          channelId: f.channelId,
          identityId: channelIdentityId(f.orgId, "573000000003@s.whatsapp.net"),
          contactId: contacto!.id,
          chatJid: "573000000003@s.whatsapp.net",
          chatKind: "individual",
          chatDisplayName: "Alias estado",
        });

        expect(await estadoChat(env, f.orgId, f.channelId, lid, "complete")).toBe(true);
        const [row] = await withTenant(db, f.orgId, (tx) =>
          tx.select({ state: schema.conversations.historyState }).from(schema.conversations).where(eq(schema.conversations.id, conv.id)),
        );
        expect(row?.state).toBe("complete");
        // Un @lid sin alias ni conversación no actualiza nada.
        expect(await estadoChat(env, f.orgId, f.channelId, "100200300999@lid", "complete")).toBe(false);
      } finally {
        await env.dispose();
      }
    });

    it("progreso: contadores derivados de la base y estado por conversación", async () => {
      const { env, f, repo, db } = await setup();
      try {
        const conv = await repo.ensureConversation({
          organizationId: f.orgId,
          channelId: f.channelId,
          identityId: randomUUID(),
          contactId: null,
          chatJid: "grupo@g.us",
          chatKind: "group",
          chatDisplayName: "Grupo",
        });
        await repo.upsertHistoryMessage({ ...historyInput(f, "G-1", T1), conversationId: conv.id });
        await repo.upsertHistoryMessage({ ...historyInput(f, "G-2", T2), conversationId: conv.id });
        expect(await repo.historyCounters(f.orgId, f.channelId)).toEqual({
          messagesImported: 2,
          mediaUploaded: 0,
          mediaUnavailable: 0,
          chatsTotal: 1,
          chatsComplete: 0,
        });
        // Estado de importación fijado directamente en la fixture: la escritura de producción va por el caso de uso.
        await withTenant(db, f.orgId, (tx) => tx.update(schema.conversations).set({ historyState: "complete" }).where(eq(schema.conversations.id, conv.id)));
        expect((await repo.historyCounters(f.orgId, f.channelId)).chatsComplete).toBe(1);
      } finally {
        await env.dispose();
      }
    });

    it("medios: guardado idempotente, cambio de estado y aislamiento entre organizaciones (RLS)", async () => {
      const { env, f, repo, db } = await setup();
      try {
        const otherOrg = randomUUID();
        await db.insert(schema.organizations).values({ id: otherOrg, name: "Otra", timezone: "Europe/Madrid" });

        const sha = "a".repeat(64);
        const key = `media/${f.orgId}/${sha}`;
        const saved = await repo.saveMediaObject({
          organizationId: f.orgId,
          objectKey: key,
          sha256: sha,
          mimeType: "image/jpeg",
          fileSize: 1234,
        });
        expect(saved.created).toBe(true);
        expect(saved.row.status).toBe("uploading");
        const again = await repo.saveMediaObject({
          organizationId: f.orgId,
          objectKey: key,
          sha256: sha,
          mimeType: "image/jpeg",
          fileSize: 1234,
        });
        expect(again).toEqual({ row: saved.row, created: false });

        expect(await repo.updateMediaObjectStatus(f.orgId, key, "stored", null)).toBe(true);
        expect((await repo.findMediaObject(f.orgId, sha))?.status).toBe("stored");
        expect((await repo.historyCounters(f.orgId, f.channelId)).mediaUploaded).toBe(1);

        // Otra organización no ve el medio, ni por hash ni por lectura directa con su contexto.
        expect(await repo.findMediaObject(otherOrg, sha)).toBeNull();
        const visibleToOther = await withTenant(db, otherOrg, (tx) => tx.select().from(schema.mediaObjects));
        expect(visibleToOther).toHaveLength(0);
        const visibleToOwner = await withTenant(db, f.orgId, (tx) => tx.select().from(schema.mediaObjects));
        expect(visibleToOwner.map((r) => r.objectKey)).toEqual([key]);

        // Una organización no puede escribir un medio en otra (WITH CHECK).
        await expect(
          withTenant(db, otherOrg, (tx) =>
            tx.insert(schema.mediaObjects).values({
              organizationId: f.orgId,
              objectKey: `media/${f.orgId}/${"b".repeat(64)}`,
              sha256: "b".repeat(64),
              mimeType: "image/png",
              fileSize: 1,
            }),
          ),
        ).rejects.toThrow();
      } finally {
        await env.dispose();
      }
    });
    it("ancla inferior por chat (D115): último mensaje con id de WhatsApp, desempate por id, solo lectura", async () => {
      const { env, f, repo, db } = await setup();
      try {
        const chatA = await repo.ensureConversation({
          organizationId: f.orgId,
          channelId: f.channelId,
          identityId: randomUUID(),
          contactId: null,
          chatJid: "ancla-a@s.whatsapp.net",
          chatKind: "individual",
          chatDisplayName: "A",
        });
        const chatB = await repo.ensureConversation({
          organizationId: f.orgId,
          channelId: f.channelId,
          identityId: randomUUID(),
          contactId: null,
          chatJid: "ancla-b@s.whatsapp.net",
          chatKind: "individual",
          chatDisplayName: "B",
        });
        // La conversación de createConversation no tiene chat_jid: sus mensajes no forman un ancla de chat del gateway.
        await repo.upsertHistoryMessage({ ...historyInput(f, "SIN-JID", T3), conversationId: f.conversationId });
        await repo.upsertHistoryMessage({ ...historyInput(f, "A-1", T1), conversationId: chatA.id });
        await repo.upsertHistoryMessage({ ...historyInput(f, "A-2", T2), conversationId: chatA.id });
        // Mensaje más reciente sin id de WhatsApp: no puede ser ancla.
        await db.insert(schema.messages).values({
          organizationId: f.orgId,
          conversationId: chatA.id,
          channelId: f.channelId,
          seq: 99,
          direction: "inbound",
          authorType: "contact",
          contentType: "text",
          content: {},
          status: "received",
          clientRef: "sin-id-wa",
          occurredAt: T3,
        });
        // Mismo occurred_at: gana el providerMessageId mayor (B-2 > B-1).
        await repo.upsertHistoryMessage({ ...historyInput(f, "B-1", T2), conversationId: chatB.id });
        await repo.upsertHistoryMessage({ ...historyInput(f, "B-2", T2), conversationId: chatB.id });
        // Otra organización: su chat no entra en el resultado del canal.
        const ajena = await createConversation(env.client);
        const chatAjeno = await repo.ensureConversation({
          organizationId: ajena.orgId,
          channelId: ajena.channelId,
          identityId: randomUUID(),
          contactId: null,
          chatJid: "ajeno@s.whatsapp.net",
          chatKind: "individual",
          chatDisplayName: "Ajeno",
        });
        await repo.upsertHistoryMessage({ ...historyInput(ajena, "O-1", T3), conversationId: chatAjeno.id });

        const contar = async () => ({
          mensajes: (await db.select().from(schema.messages)).length,
          conversaciones: (await db.select().from(schema.conversations)).length,
        });
        const antes = await contar();
        const anclas = await repo.listLastAnchorsForGateway(f.orgId, f.channelId);
        expect(await contar()).toEqual(antes);

        expect(anclas.sort((x, y) => x.chatKey.localeCompare(y.chatKey))).toEqual([
          { chatKey: "ancla-a@s.whatsapp.net", providerMessageId: "A-2", occurredAt: T2 },
          { chatKey: "ancla-b@s.whatsapp.net", providerMessageId: "B-2", occurredAt: T2 },
        ]);
      } finally {
        await env.dispose();
      }
    });

    it("ancla superior de una ventana (recuperación manual): el mensaje más antiguo desde `desde` por chat, con fromMe y participante; solo lectura", async () => {
      const { env, f, repo, db } = await setup();
      try {
        const ensure = (chatJid: string) =>
          repo.ensureConversation({
            organizationId: f.orgId,
            channelId: f.channelId,
            identityId: randomUUID(),
            contactId: null,
            chatJid,
            chatKind: "individual",
            chatDisplayName: chatJid,
          });
        const chatA = await ensure("ventana-a@s.whatsapp.net");
        const chatB = await ensure("ventana-b@s.whatsapp.net");
        const chatC = await ensure("ventana-c@s.whatsapp.net");
        // A: T1 (antes de desde), T2 (desde, inclusive: es la ancla), T3 saliente. La ancla de A es A-2, no A-3.
        await repo.upsertHistoryMessage({ ...historyInput(f, "A-1", T1), conversationId: chatA.id });
        await repo.upsertHistoryMessage({ ...historyInput(f, "A-2", T2), conversationId: chatA.id });
        await repo.upsertHistoryMessage({ ...historyInput(f, "A-3", T3), direction: "outbound", conversationId: chatA.id });
        // B: mismo instante (T3): desempata el providerMessageId menor; el remitente entrante viaja con la ancla.
        await repo.upsertHistoryMessage({ ...historyInput(f, "B-2", T3), senderJid: "5215599@s.whatsapp.net", conversationId: chatB.id });
        await repo.upsertHistoryMessage({ ...historyInput(f, "B-1", T3), senderJid: "5215599@s.whatsapp.net", conversationId: chatB.id });
        // C: solo mensajes anteriores a desde: no tiene ancla de ventana.
        await repo.upsertHistoryMessage({ ...historyInput(f, "C-1", T1), conversationId: chatC.id });

        const contar = async () => ({
          mensajes: (await db.select().from(schema.messages)).length,
          conversaciones: (await db.select().from(schema.conversations)).length,
        });
        const antes = await contar();
        const anclas = await repo.listWindowAnchorsForGateway(f.orgId, f.channelId, T2);
        expect(await contar()).toEqual(antes);

        expect(anclas.sort((x, y) => x.chatKey.localeCompare(y.chatKey))).toEqual([
          { chatKey: "ventana-a@s.whatsapp.net", providerMessageId: "A-2", occurredAt: T2, fromMe: false, senderJid: null },
          { chatKey: "ventana-b@s.whatsapp.net", providerMessageId: "B-1", occurredAt: T3, fromMe: false, senderJid: "5215599@s.whatsapp.net" },
        ]);
      } finally {
        await env.dispose();
      }
    });
  });
}
