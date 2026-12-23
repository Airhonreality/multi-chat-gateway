import { and, eq, sql } from "drizzle-orm";
import { channelIdentityId } from "@agency/core";
import { type Db, type Tx, withTenant } from "../src/connection";
import * as schema from "../src/schema";
import { nombreRealWhatsapp } from "../src/nombre-whatsapp";

/*
 * Fixture de prueba: ingesta idempotente de un texto entrante por SQL directo (docs/03 §3). NO es código de servicio:
 * la ingesta de producción es el caso de uso de core (R6). Vive en test/ para que ningún código de la aplicación pueda
 * escribir mensajes o conversaciones por esta vía. Lo usan las pruebas de identidad, idempotencia y última hora.
 */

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
        .values({ organizationId: input.organizationId, displayName: nombreRealWhatsapp(input.contactDisplayName) ?? "" })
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
        // Nunca retrocede: el más reciente por tiempo entre la hora actual y la guardada.
        lastMessageAt: sql`greatest(${schema.conversations.lastMessageAt}, ${now.toISOString()}::timestamptz)`,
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
