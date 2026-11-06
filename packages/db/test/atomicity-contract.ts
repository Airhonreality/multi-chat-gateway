import { eq, and } from "drizzle-orm";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  applyDeliveryStatus,
  approveAiDraft,
  channelIdentityId,
  createQuote,
  dispatchMessage,
  ingestInbound,
  type TxRepos,
  type UnitOfWork,
} from "@agency/core";
import { CHANNELS, CONVERSATIONS, ORG_CARPINTERIA } from "@agency/mock";
import { randomUUID } from "node:crypto";
import type { InboundEventV1 } from "@agency/contracts";
import type { LiveContainer } from "../src/live-container";
import * as schema from "../src/schema";

/*
 * Atomicidad de los casos de uso multi-paso (docs/decisions/e5-base-de-datos.md, §10).
 * Cada prueba hace que un paso falle DESPUÉS de haber escrito en la transacción real y comprueba
 * que no queda nada escrito. Se ejecuta con PGlite y con Postgres real.
 */

const FAULT = "fallo simulado";

type AnyMethod = (...args: unknown[]) => Promise<unknown>;

/** Repositorio que ejecuta la operación real y después lanza: lo ya escrito debe deshacerse. */
function failAfter<T extends object>(repo: T, method: keyof T & string): T {
  const real = (repo[method] as unknown as AnyMethod).bind(repo);
  const failing: AnyMethod = async (...args) => {
    await real(...args);
    throw new Error(FAULT);
  };
  return Object.create(repo, { [method]: { value: failing } }) as T;
}

/** Unidad de trabajo real que sustituye un repositorio dentro de cada transacción. */
function uowWith<K extends keyof TxRepos>(
  base: UnitOfWork<TxRepos>,
  key: K,
  wrap: (repo: TxRepos[K]) => TxRepos[K],
): UnitOfWork<TxRepos> {
  return {
    run: (fn) => base.run((repos) => fn({ ...repos, [key]: wrap(repos[key]) })),
  };
}

interface Snapshot {
  version: number;
  lastSeq: number;
  messages: number;
  outbox: number;
}

async function snapshot(c: LiveContainer, conversationId: string, organizationId: string): Promise<Snapshot> {
  const [conv] = await c.client.db
    .select({ version: schema.conversations.version, lastSeq: schema.conversations.lastSeq })
    .from(schema.conversations)
    .where(eq(schema.conversations.id, conversationId));
  const messages = await c.client.db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(eq(schema.messages.conversationId, conversationId));
  const outbox = await c.client.db
    .select({ id: schema.outbox.id })
    .from(schema.outbox)
    .where(eq(schema.outbox.organizationId, organizationId));
  return { version: conv!.version, lastSeq: conv!.lastSeq, messages: messages.length, outbox: outbox.length };
}

/** Deja la conversación dentro de la ventana de 24 h para que el envío no se rechace. */
async function openWindow(c: LiveContainer, conversationId: string): Promise<void> {
  await c.client.db
    .update(schema.conversations)
    .set({ lastInboundAt: new Date() })
    .where(eq(schema.conversations.id, conversationId));
}

export interface OpenedContainer {
  container: LiveContainer;
  /** Libera recursos externos (base temporal). */
  dispose: () => Promise<void>;
}

export function atomicityContract(
  label: string,
  open: () => Promise<OpenedContainer>,
  suite: typeof describe = describe,
): void {
  suite(`atomicidad de casos de uso (${label})`, () => {
    let c: LiveContainer;
    let dispose: () => Promise<void> = async () => undefined;
    const org = ORG_CARPINTERIA.id;
    const conv = CONVERSATIONS[4]!;
    const channelId = CHANNELS[0]!.id;

    beforeAll(async () => {
      const opened = await open();
      c = opened.container;
      dispose = opened.dispose;
      await c.seedFixtures();
    }, 120_000);

    afterAll(async () => {
      await c.close();
      await dispose();
    });

    const deps = (uow = c.uow) => ({
      conversations: c.conversations,
      messages: c.messages,
      outbox: c.outbox,
      uow,
      clock: c.clock,
      ids: c.ids,
    });

    it("respuesta del operador: si falla tras encolar, no queda mensaje, ni avance de secuencia, ni outbox", async () => {
      await openWindow(c, conv.id);
      const before = await snapshot(c, conv.id, org);
      const failing = uowWith(c.uow, "outbox", (repo) => failAfter(repo, "insert"));
      await expect(
        dispatchMessage(
          { organizationId: org, conversationId: conv.id, intent: { kind: "text", text: "Hola" }, actor: "human", expectedVersion: null, actorMembershipId: null },
          deps(failing),
        ),
      ).rejects.toThrow(FAULT);
      expect(await snapshot(c, conv.id, org)).toEqual(before);

      // Control: sin fallo, el mismo envío sí deja mensaje, secuencia y outbox.
      const sent = await dispatchMessage(
        { organizationId: org, conversationId: conv.id, intent: { kind: "text", text: "Hola" }, actor: "human", expectedVersion: null, actorMembershipId: null },
        deps(),
      );
      expect(sent.ok).toBe(true);
      const after = await snapshot(c, conv.id, org);
      expect(after.messages).toBe(before.messages + 1);
      expect(after.lastSeq).toBe(before.lastSeq + 1);
      expect(after.outbox).toBe(before.outbox + 1);
    });

    it("aprobar borrador de IA: si falla al marcar el borrador, el mensaje tampoco se guarda", async () => {
      await openWindow(c, conv.id);
      const draftId = await c.aiDrafts.create({
        organizationId: org,
        conversationId: conv.id,
        messageId: null,
        aiRunId: null,
        reason: "atomicidad",
        body: "Borrador de prueba de atomicidad",
        actions: null,
        status: "pending",
        decidedByMembershipId: null,
        decidedAt: null,
      });
      const before = await snapshot(c, conv.id, org);
      const failing = uowWith(c.uow, "aiDrafts", (repo) => failAfter(repo, "updateStatus"));
      await expect(
        approveAiDraft(
          { organizationId: org, draftId, editedBody: null, actorMembershipId: null },
          { ...deps(failing), aiDrafts: c.aiDrafts },
        ),
      ).rejects.toThrow(FAULT);
      expect((await c.aiDrafts.findById(draftId, org))?.status).toBe("pending");
      expect(await snapshot(c, conv.id, org)).toEqual(before);

      const approved = await approveAiDraft(
        { organizationId: org, draftId, editedBody: null, actorMembershipId: null },
        { ...deps(), aiDrafts: c.aiDrafts },
      );
      expect(approved.ok).toBe(true);
      expect((await c.aiDrafts.findById(draftId, org))?.status).toBe("approved");
    });

    it("ingesta: si falla a mitad, no quedan evento, contacto, conversación ni mensaje", async () => {
      const externalContactId = `+3461${randomUUID().replace(/\D/g, "").slice(0, 7)}`;
      const providerEventId = `evt-atomic-${randomUUID()}`;
      const event: InboundEventV1 = {
        schemaVersion: 1,
        organizationId: org,
        channelId,
        provider: CHANNELS[0]!.provider,
        providerEventId,
        providerMessageId: `wamid-${providerEventId}`,
        externalContactId,
        contactDisplayName: "Cliente atómico",
        occurredAt: new Date().toISOString(),
        direction: "inbound",
        content: { type: "text", text: "Hola, quiero presupuesto" },
      };
      const input = { event, organizationId: org, channelId, signatureVerified: true };
      const ingestDeps = (uow: UnitOfWork<TxRepos>) => ({
        conversations: c.conversations,
        messages: c.messages,
        inboundEvents: c.inboundEvents,
        contacts: c.contacts,
        uow,
        clock: c.clock,
        ids: c.ids,
      });
      const failing = uowWith(c.uow, "messages", (repo) => failAfter(repo, "save"));
      await expect(ingestInbound(input, ingestDeps(failing))).rejects.toThrow(FAULT);

      const events = await c.client.db
        .select({ id: schema.inboundEvents.id })
        .from(schema.inboundEvents)
        .where(eq(schema.inboundEvents.providerEventId, providerEventId));
      const identities = await c.client.db
        .select({ id: schema.contactIdentities.id })
        .from(schema.contactIdentities)
        .where(eq(schema.contactIdentities.externalId, externalContactId));
      const threads = await c.client.db
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(eq(schema.conversations.identityId, channelIdentityId(org, externalContactId)));
      expect({ events: events.length, identities: identities.length, threads: threads.length }).toEqual({
        events: 0,
        identities: 0,
        threads: 0,
      });

      // Control: sin fallo, la misma entrada crea el hilo y un único mensaje.
      const ok = await ingestInbound(input, ingestDeps(c.uow));
      expect(ok.ok && ok.value.isDuplicate).toBe(false);
      const messages = await c.client.db
        .select({ id: schema.messages.id })
        .from(schema.messages)
        .where(eq(schema.messages.clientRef, providerEventId));
      expect(messages).toHaveLength(1);
    });

    it("recibo de entrega: si falla al aplicarlo, el mensaje conserva su estado y no hay traza", async () => {
      const sent = await dispatchMessage(
        { organizationId: org, conversationId: conv.id, intent: { kind: "text", text: "Recibo" }, actor: "human", expectedVersion: null, actorMembershipId: null },
        deps(),
      );
      if (!sent.ok || sent.value.canceled || !sent.value.messageId) throw new Error("setup: envío no creado");
      const messageId = sent.value.messageId;
      const wamid = `wamid.atomic-${randomUUID()}`;
      await c.messages.updateStatus(messageId, org, "sent", wamid, null);
      const traces = async () =>
        (await c.client.db
          .select({ id: schema.messageReceipts.id })
          .from(schema.messageReceipts)
          .where(eq(schema.messageReceipts.messageId, messageId))).length;
      const tracesBefore = await traces();

      const failing = uowWith(c.uow, "receipts", (repo) => failAfter(repo, "applyReceipt"));
      await expect(
        applyDeliveryStatus(
          { organizationId: org, providerMessageId: wamid, status: "delivered", occurredAt: new Date(), errorCode: null },
          { uow: failing },
        ),
      ).rejects.toThrow(FAULT);
      const after = await c.messages.findById(messageId, org);
      expect(after?.status).toBe("sent");
      expect(after?.deliveredAt).toBeNull();
      expect(await traces()).toBe(tracesBefore);

      const applied = await applyDeliveryStatus(
        { organizationId: org, providerMessageId: wamid, status: "delivered", occurredAt: new Date(), errorCode: null },
        { uow: c.uow },
      );
      expect(applied.ok && applied.value.outcome).toBe("applied");
    });

    it("cotización: si falla al guardarla, no queda cotización", async () => {
      const item = (await c.catalog.search(org, "", 50)).find(
        (p) => p.status === "active" && p.priceMinor !== null && p.currency !== null,
      );
      if (!item) throw new Error("setup: sin producto con precio");
      const countQuotes = async () =>
        (await c.client.db.select({ id: schema.quotes.id }).from(schema.quotes).where(and(
          eq(schema.quotes.organizationId, org),
          eq(schema.quotes.contactId, conv.contactId),
        ))).length;
      const before = await countQuotes();
      const quoteDeps = (uow: UnitOfWork<TxRepos>) => ({
        conversations: c.conversations,
        contacts: c.contacts,
        catalog: c.catalog,
        quotes: c.quotes,
        uow,
        clock: c.clock,
        ids: c.ids,
      });
      const input = {
        organizationId: org,
        conversationId: conv.id,
        lines: [{ catalogItemId: item.id, quantity: 1 }],
        validUntil: null,
        actorMembershipId: null,
      };
      const failing = uowWith(c.uow, "quotes", (repo) => failAfter(repo, "save"));
      await expect(createQuote(input, quoteDeps(failing))).rejects.toThrow(FAULT);
      expect(await countQuotes()).toBe(before);

      const created = await createQuote(input, quoteDeps(c.uow));
      expect(created.ok).toBe(true);
      expect(await countQuotes()).toBe(before + 1);
    });
  });
}
