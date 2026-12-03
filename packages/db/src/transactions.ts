import { and, eq, sql } from "drizzle-orm";
import { channelIdentityId } from "@agency/core";
import { type Db, type Tx, withTenant } from "./connection";
import { casAdvanceConversation } from "./repositories";
import * as schema from "./schema";

/*
 * Transacciones de E5 (docs/02-datos.md §10, docs/03-mensajeria.md §3 y §4.2).
 * Cada función es una única transacción con contexto de organización (RLS).
 */

// ---------------------------------------------------------------------------
// Despacho de mensajes con CAS (docs/03 §4.2)
// ---------------------------------------------------------------------------

export interface DispatchInput {
  organizationId: string;
  conversationId: string;
  actor: "human" | "ai";
  /** Obligatorio para la IA: la versión que leyó al empezar. `null` para humanos. */
  expectedVersion: number | null;
  text: string;
  actorMembershipId?: string | null;
  aiRunId?: string | null;
}

export type DispatchResult =
  | { canceled: false; messageId: string; seq: number; version: number; reason: null }
  | { canceled: true; messageId: null; seq: null; version: null; reason: "automode_changed" | "not_found" };

/**
 * Una transacción: CAS sobre la conversación, inserción del mensaje y del evento en outbox.
 * Si la IA llega tarde (automode o versión cambiados), no envía: guarda un borrador.
 */
export async function dispatchMessage(db: Db, input: DispatchInput): Promise<DispatchResult> {
  if (input.actor === "ai" && input.expectedVersion === null) {
    throw new Error("dispatchMessage: la IA debe indicar expectedVersion");
  }
  return withTenant(db, input.organizationId, (tx) => dispatchInTx(tx, input));
}

/** Paso de despacho dentro de una transacción ya abierta. Expuesto para pruebas de concurrencia. */
export async function dispatchInTx(tx: Tx, input: DispatchInput): Promise<DispatchResult> {
  const isAi = input.actor === "ai";
  const cas = await casAdvanceConversation(tx, {
    id: input.conversationId,
    organizationId: input.organizationId,
    expectedVersion: input.expectedVersion,
    requireAiOn: isAi,
  });

  if (!cas) {
    if (isAi) {
      await tx.insert(schema.aiDrafts).values({
        organizationId: input.organizationId,
        conversationId: input.conversationId,
        messageId: null,
        aiRunId: input.aiRunId ?? null,
        reason: "automode_changed",
        body: input.text,
        actions: [],
        status: "pending",
      });
      return { canceled: true, messageId: null, seq: null, version: null, reason: "automode_changed" };
    }
    return { canceled: true, messageId: null, seq: null, version: null, reason: "not_found" };
  }

  // Un envío humano toma el hilo: AI_ON pasa a HUMAN en la misma transacción.
  if (!isAi) {
    await tx
      .update(schema.conversations)
      .set({ automode: "HUMAN", automodeReason: "manual", automodeChangedAt: new Date() })
      .where(and(
        eq(schema.conversations.id, input.conversationId),
        eq(schema.conversations.organizationId, input.organizationId),
        eq(schema.conversations.automode, "AI_ON"),
      ));
  }

  const messageId = crypto.randomUUID();
  await tx.insert(schema.messages).values({
    id: messageId,
    organizationId: input.organizationId,
    conversationId: input.conversationId,
    channelId: sql`(select channel_id from conversations where id = ${input.conversationId})`,
    seq: cas.lastSeq,
    direction: "outbound",
    authorType: isAi ? "ai" : "human",
    authorMembershipId: isAi ? null : (input.actorMembershipId ?? null),
    aiRunId: isAi ? (input.aiRunId ?? null) : null,
    contentType: "text",
    body: input.text,
    content: { type: "text", text: input.text },
    status: "queued",
    clientRef: messageId,
  });

  await tx
    .insert(schema.outbox)
    .values({
      organizationId: input.organizationId,
      aggregateType: "message",
      aggregateId: messageId,
      kind: "message.send",
      payload: { messageId, conversationId: input.conversationId },
      dedupeKey: messageId,
      status: "pending",
      nextAttemptAt: sql`now()`,
    })
    .onConflictDoNothing({ target: [schema.outbox.kind, schema.outbox.dedupeKey] });

  return { canceled: false, messageId, seq: cas.lastSeq, version: cas.version, reason: null };
}

// ---------------------------------------------------------------------------
// Ingesta idempotente (docs/03 §3)
// ---------------------------------------------------------------------------

export interface IngestTextInput {
  organizationId: string;
  channelId: string;
  providerEventId: string;
  providerMessageId: string;
  externalContactId: string;
  contactDisplayName: string;
  text: string;
  payloadRaw: unknown;
  signatureVerified: boolean;
}

export interface IngestTextResult {
  isDuplicate: boolean;
  eventId: string;
  conversationId: string | null;
  messageId: string | null;
  routedToAi: boolean;
}

/**
 * Procesa un evento entrante de texto. Un mismo `(channel_id, provider_event_id)` produce
 * como mucho un mensaje, aunque llegue varias veces o en paralelo.
 */
export async function ingestInboundText(db: Db, input: IngestTextInput): Promise<IngestTextResult> {
  return withTenant(db, input.organizationId, async (tx) => {
    const [event] = await tx
      .insert(schema.inboundEvents)
      .values({
        organizationId: input.organizationId,
        channelId: input.channelId,
        providerEventId: input.providerEventId,
        payloadRaw: input.payloadRaw,
        signatureVerified: input.signatureVerified,
        receivedAt: new Date(),
      })
      .onConflictDoNothing({ target: [schema.inboundEvents.channelId, schema.inboundEvents.providerEventId] })
      .returning({ id: schema.inboundEvents.id });

    if (!event) {
      const [existing] = await tx
        .select({ id: schema.inboundEvents.id })
        .from(schema.inboundEvents)
        .where(and(
          eq(schema.inboundEvents.channelId, input.channelId),
          eq(schema.inboundEvents.providerEventId, input.providerEventId),
        ));
      return { isDuplicate: true, eventId: existing!.id, conversationId: null, messageId: null, routedToAi: false };
    }

    // Identidad del contacto en este canal (regla de unicidad por canal y external_id).
    let [identity] = await tx
      .select()
      .from(schema.contactIdentities)
      .where(and(
        eq(schema.contactIdentities.channelId, input.channelId),
        eq(schema.contactIdentities.externalId, input.externalContactId),
      ));
    if (!identity) {
      const [contact] = await tx
        .insert(schema.contacts)
        .values({ organizationId: input.organizationId, displayName: input.contactDisplayName })
        .returning({ id: schema.contacts.id });
      [identity] = await tx
        .insert(schema.contactIdentities)
        .values({
          organizationId: input.organizationId,
          contactId: contact!.id,
          channelId: input.channelId,
          externalId: input.externalContactId,
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
        })
        .onConflictDoNothing({ target: [schema.contactIdentities.channelId, schema.contactIdentities.externalId] })
        .returning();
      if (!identity) {
        throw new Error("ingesta: conflicto de identidad sin fila");
      }
    }

    // Un hilo por identidad y canal. `identity_id` es el uuid estable de core (no el id externo).
    const conversationIdentity = channelIdentityId(input.organizationId, input.externalContactId);
    let [conversation] = await tx
      .select()
      .from(schema.conversations)
      .where(and(
        eq(schema.conversations.channelId, input.channelId),
        eq(schema.conversations.identityId, conversationIdentity),
      ));
    if (!conversation) {
      [conversation] = await tx
        .insert(schema.conversations)
        .values({
          organizationId: input.organizationId,
          channelId: input.channelId,
          contactId: identity.contactId,
          identityId: conversationIdentity,
        })
        .onConflictDoNothing({ target: [schema.conversations.channelId, schema.conversations.identityId] })
        .returning();
      if (!conversation) throw new Error("ingesta: conflicto de hilo sin fila");
    }

    // Mismo mensaje del proveedor llegado en otro evento: no consume secuencia ni duplica.
    const [sameMessage] = await tx
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .where(and(
        eq(schema.messages.conversationId, conversation.id),
        eq(schema.messages.clientRef, input.providerMessageId),
      ));
    if (sameMessage) {
      await tx
        .update(schema.inboundEvents)
        .set({ processedAt: new Date() })
        .where(eq(schema.inboundEvents.id, event.id));
      return {
        isDuplicate: true,
        eventId: event.id,
        conversationId: conversation.id,
        messageId: sameMessage.id,
        routedToAi: false,
      };
    }

    // Secuencia monótona asignada en la misma transacción que el mensaje.
    const now = new Date();
    const [advanced] = await tx
      .update(schema.conversations)
      .set({
        lastSeq: sql`${schema.conversations.lastSeq} + 1`,
        lastMessageAt: now,
        lastInboundAt: now,
        unreadCount: sql`${schema.conversations.unreadCount} + 1`,
        updatedAt: now,
      })
      .where(eq(schema.conversations.id, conversation.id))
      .returning({ lastSeq: schema.conversations.lastSeq, automode: schema.conversations.automode });

    const messageId = crypto.randomUUID();
    await tx.insert(schema.messages).values({
      id: messageId,
      organizationId: input.organizationId,
      conversationId: conversation.id,
      channelId: sql`(select channel_id from conversations where id = ${conversation.id})`,
      seq: advanced!.lastSeq,
      direction: "inbound",
      authorType: "contact",
      contentType: "text",
      body: input.text,
      content: { type: "text", text: input.text },
      status: "received",
      providerMessageId: input.providerMessageId,
      clientRef: input.providerMessageId,
    });

    await tx
      .update(schema.inboundEvents)
      .set({ processedAt: now })
      .where(eq(schema.inboundEvents.id, event.id));

    return {
      isDuplicate: false,
      eventId: event.id,
      conversationId: conversation.id,
      messageId,
      routedToAi: advanced!.automode === "AI_ON",
    };
  });
}
