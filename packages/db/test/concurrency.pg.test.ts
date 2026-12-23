import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  channelIdentityId,
  dispatchMessage,
  ingestInbound,
  setAutomode,
  type DispatchMessageOutput,
  type IngestInboundOutput,
} from "@agency/core";
import type { InboundEventV1 } from "@agency/contracts";
import { DevSecretsPort } from "@agency/mock";
import { dispatchMessage as dispatchMessageCas } from "./dispatch-referencia";
import { createLiveContainer, type LiveContainer } from "../src/live-container";
import * as schema from "../src/schema";
import { createConversation, type ConversationFixture } from "./helpers";
import { createPgTestDatabase, describePg, type PgTestDatabase } from "./pg-helpers";

/*
 * Concurrencia real entre conexiones de Postgres (no PGlite, que serializa las transacciones).
 * Cada prueba lanza varias operaciones a la vez y comprueba el resultado en la base.
 */

async function openWindow(pgt: PgTestDatabase, conversationId: string): Promise<void> {
  await pgt.client.db
    .update(schema.conversations)
    .set({ lastInboundAt: new Date() })
    .where(eq(schema.conversations.id, conversationId));
}

async function conversationRow(pgt: PgTestDatabase, conversationId: string) {
  const [row] = await pgt.client.db
    .select()
    .from(schema.conversations)
    .where(eq(schema.conversations.id, conversationId));
  return row!;
}

async function messagesOf(pgt: PgTestDatabase, conversationId: string) {
  return pgt.client.db
    .select({ id: schema.messages.id, seq: schema.messages.seq, authorType: schema.messages.authorType })
    .from(schema.messages)
    .where(eq(schema.messages.conversationId, conversationId));
}

describePg("concurrencia real con Postgres", () => {
  let pgt: PgTestDatabase;
  let c: LiveContainer;

  beforeAll(async () => {
    pgt = await createPgTestDatabase();
    c = await createLiveContainer({ databaseUrl: pgt.url, secrets: new DevSecretsPort() });
  }, 120_000);

  afterAll(async () => {
    await c.close();
    await pgt.dispose();
  });

  const dispatchDeps = () => ({
    conversations: c.conversations,
    messages: c.messages,
    outbox: c.outbox,
    uow: c.uow,
    clock: c.clock,
    ids: c.ids,
  });

  it("(b) CAS de despacho de IA: cuatro envíos concurrentes con la misma versión, exactamente uno gana", async () => {
    const f: ConversationFixture = await createConversation(pgt.client, { automode: "AI_ON" });
    await openWindow(pgt, f.conversationId);
    const version = (await conversationRow(pgt, f.conversationId)).version;

    const results = await Promise.all(
      [0, 1, 2, 3].map((i) =>
        dispatchMessage(
          {
            organizationId: f.orgId,
            conversationId: f.conversationId,
            intent: { kind: "text", text: `Respuesta IA ${i}` },
            actor: "ai",
            expectedVersion: version,
            actorMembershipId: null,
          },
          dispatchDeps(),
        ),
      ),
    );
    const outputs = results.map((r) => {
      if (!r.ok) throw new Error(r.error.message);
      return r.value as DispatchMessageOutput;
    });
    expect(outputs.filter((o) => !o.canceled)).toHaveLength(1);
    expect(outputs.filter((o) => o.canceled && o.reason === "VERSION_CONFLICT")).toHaveLength(3);

    const row = await conversationRow(pgt, f.conversationId);
    expect(row.version).toBe(version + 1);
    expect(row.lastSeq).toBe(1);
    expect(await messagesOf(pgt, f.conversationId)).toHaveLength(1);
  });

  it("(b) CAS de despacho a nivel de base (transactions.ts): dos envíos concurrentes con la misma versión, uno gana", async () => {
    const f = await createConversation(pgt.client, { automode: "AI_ON" });
    await openWindow(pgt, f.conversationId);
    const version = (await conversationRow(pgt, f.conversationId)).version;
    const input = (text: string) => ({
      organizationId: f.orgId,
      conversationId: f.conversationId,
      actor: "ai" as const,
      expectedVersion: version,
      text,
    });
    const results = await Promise.all([
      dispatchMessageCas(pgt.client.db, input("A")),
      dispatchMessageCas(pgt.client.db, input("B")),
    ]);
    expect(results.filter((r) => !r.canceled)).toHaveLength(1);
    expect(results.filter((r) => r.canceled)).toHaveLength(1);
    expect(await messagesOf(pgt, f.conversationId)).toHaveLength(1);
  });

  it("(b) operadores concurrentes sin versión: los tres envíos se confirman con secuencias distintas", async () => {
    const f = await createConversation(pgt.client, { automode: "HUMAN" });
    await openWindow(pgt, f.conversationId);
    const results = await Promise.all(
      [1, 2, 3].map((i) =>
        dispatchMessage(
          {
            organizationId: f.orgId,
            conversationId: f.conversationId,
            intent: { kind: "text", text: `Operador ${i}` },
            actor: "human",
            expectedVersion: null,
            actorMembershipId: null,
          },
          dispatchDeps(),
        ),
      ),
    );
    expect(results.every((r) => r.ok && r.value.canceled === false)).toBe(true);
    const seqs = (await messagesOf(pgt, f.conversationId)).map((m) => m.seq).sort((x, y) => x - y);
    expect(seqs).toEqual([1, 2, 3]);
  });

  it("(c) CAS de automode: dos cambios concurrentes con la misma versión, uno gana", async () => {
    const f = await createConversation(pgt.client, { automode: "AI_ON" });
    const version = (await conversationRow(pgt, f.conversationId)).version;
    const change = (reason: string) =>
      setAutomode(
        {
          organizationId: f.orgId,
          conversationId: f.conversationId,
          automode: "HUMAN",
          reason,
          actorMembershipId: null,
          expectedVersion: version,
        },
        { conversations: c.conversations, clock: c.clock, ids: c.ids },
      );
    const [first, second] = await Promise.all([change("operador A"), change("operador B")]);
    const results = [first, second];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const loser = results.find((r) => !r.ok);
    expect(loser && !loser.ok ? loser.error.code : null).toBe("CONCURRENT_UPDATE");

    const row = await conversationRow(pgt, f.conversationId);
    expect(row.automode).toBe("HUMAN");
    expect(row.version).toBe(version + 1);
  });

  it("(c) repositorio: cuatro setAutomodeIfVersion concurrentes con la misma versión, solo uno se aplica", async () => {
    const f = await createConversation(pgt.client, { automode: "AI_ON" });
    const version = (await conversationRow(pgt, f.conversationId)).version;
    const results = await Promise.all(
      [0, 1, 2, 3].map(() =>
        c.conversations.setAutomodeIfVersion(f.conversationId, f.orgId, version, "HUMAN", "carrera"),
      ),
    );
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });

  const inbound = (orgId: string, channelId: string, externalContactId: string, providerEventId: string): InboundEventV1 => ({
    schemaVersion: 1,
    organizationId: orgId,
    channelId,
    provider: "simulated",
    providerEventId,
    providerMessageId: `wamid-${providerEventId}`,
    externalContactId,
    contactDisplayName: "Cliente concurrente",
    occurredAt: new Date().toISOString(),
    direction: "inbound",
    content: { type: "text", text: `Mensaje ${providerEventId}` },
  });
  const ingestDeps = () => ({
    conversations: c.conversations,
    messages: c.messages,
    inboundEvents: c.inboundEvents,
    contacts: c.contacts,
    uow: c.uow,
    clock: c.clock,
    ids: c.ids,
  });
  const phone = () => `+3462${randomUUID().replace(/\D/g, "").slice(0, 7)}`;

  it("(d) ingesta idempotente: cinco entregas concurrentes del mismo evento producen un único mensaje", async () => {
    const f = await createConversation(pgt.client);
    const externalContactId = phone();
    const providerEventId = `evt-dup-${randomUUID()}`;
    const event = inbound(f.orgId, f.channelId, externalContactId, providerEventId);
    const results = await Promise.all(
      [0, 1, 2, 3, 4].map(() =>
        ingestInbound({ event, organizationId: f.orgId, channelId: f.channelId, signatureVerified: true }, ingestDeps()),
      ),
    );
    const outputs = results.map((r) => {
      if (!r.ok) throw new Error(r.error.message);
      return r.value as IngestInboundOutput;
    });
    expect(outputs.filter((o) => !o.isDuplicate)).toHaveLength(1);

    const events = await pgt.client.db
      .select({ id: schema.inboundEvents.id })
      .from(schema.inboundEvents)
      .where(eq(schema.inboundEvents.providerEventId, providerEventId));
    expect(events).toHaveLength(1);
    const messages = await pgt.client.db
      .select({ seq: schema.messages.seq })
      .from(schema.messages)
      .where(eq(schema.messages.clientRef, providerEventId));
    expect(messages).toEqual([{ seq: 1 }]);
  });

  it("(d) ingesta concurrente de eventos distintos de un contacto nuevo: secuencias 1..N sin huecos ni duplicados", async () => {
    const f = await createConversation(pgt.client);
    const externalContactId = phone();
    const ids = [0, 1, 2, 3].map((i) => `evt-new-${i}-${randomUUID()}`);
    const results = await Promise.all(
      ids.map((providerEventId) =>
        ingestInbound(
          {
            event: inbound(f.orgId, f.channelId, externalContactId, providerEventId),
            organizationId: f.orgId,
            channelId: f.channelId,
            signatureVerified: true,
          },
          ingestDeps(),
        ),
      ),
    );
    const failures = results.flatMap((r) => (r.ok ? [] : [r.error.message]));
    expect(failures).toEqual([]);

    const threadId = await conversationOf(pgt, f.orgId, externalContactId);
    const threads = await pgt.client.db
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(and(
        eq(schema.conversations.channelId, f.channelId),
        eq(schema.conversations.identityId, channelIdentityId(f.orgId, externalContactId)),
      ));
    expect(threads).toHaveLength(1);
    const seqs = (await messagesOf(pgt, threadId)).map((m) => m.seq).sort((x, y) => x - y);
    expect(seqs).toEqual([1, 2, 3, 4]);
  });
});

/** Id del hilo de un contacto externo dentro de la organización (lectura de servicio). */
async function conversationOf(pgt: PgTestDatabase, orgId: string, externalContactId: string): Promise<string> {
  const [row] = await pgt.client.db
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(and(
      eq(schema.conversations.organizationId, orgId),
      eq(schema.conversations.identityId, channelIdentityId(orgId, externalContactId)),
    ));
  return row!.id;
}
