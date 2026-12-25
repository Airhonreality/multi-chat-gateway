import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { DevSecretsPort } from "@agency/mock";
import type { HistoryEventV2, InboundEventV1 } from "@agency/contracts";
import { ingestHistoryEvent, ingestInbound } from "@agency/core";
import { createLiveContainer } from "../src/live-container";
import * as schema from "../src/schema";
import { createConversation, openMigrated } from "./helpers";

/*
 * Regresión (FALLO 2 de la sincronización): un mensaje que ya llegó por historial, y luego llega en vivo con el mismo
 * id de WhatsApp, es un duplicado idempotente. Antes la ingesta en vivo buscaba el duplicado solo por clientRef
 * (id del evento) y la inserción chocaba con messages_channel_provider_message_unique (23505).
 */

const T0 = new Date("2026-12-20T10:00:00Z");
const CHAT = "34644000009@s.whatsapp.net";

async function montar() {
  const client = await openMigrated();
  const container = await createLiveContainer({
    pglite: client,
    secrets: new DevSecretsPort(),
    clock: { now: () => T0 },
  });
  const fixture = await createConversation(client);
  const deps = {
    conversations: container.conversations,
    messages: container.messages,
    inboundEvents: container.inboundEvents,
    contacts: container.contacts,
    jobs: container.jobs,
    clock: container.clock,
    ids: container.ids,
    uow: container.uow,
  };
  return { client, fixture, deps };
}

function eventoHistorial(orgId: string, channelId: string, wa: string): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: orgId,
    channelId,
    provider: "baileys-gateway",
    providerMessageId: wa,
    chatJid: CHAT,
    chatKind: "individual",
    chatDisplayName: "Cliente Regresión",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: T0.toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: "Hola desde el historial" },
    origin: "history",
  } as HistoryEventV2;
}

function eventoVivo(orgId: string, channelId: string, wa: string, idEvento: string): InboundEventV1 {
  return {
    schemaVersion: 1,
    organizationId: orgId,
    channelId,
    provider: "baileys-gateway",
    providerEventId: idEvento,
    providerMessageId: wa,
    externalContactId: CHAT,
    contactDisplayName: "Cliente Regresión",
    occurredAt: T0.toISOString(),
    direction: "inbound",
    content: { type: "text", text: "Hola desde el historial" },
  } as InboundEventV1;
}

describe("ingesta en vivo de un mensaje ya guardado por historial", () => {
  it("historial primero y luego en vivo con el mismo id de WhatsApp: duplicado sin error y sin segundo mensaje", async () => {
    const { client, fixture, deps } = await montar();
    try {
      const { orgId, channelId } = fixture;
      const porHistorial = await ingestHistoryEvent(
        { event: eventoHistorial(orgId, channelId, "WA-900"), organizationId: orgId, channelId, signatureVerified: true },
        deps,
      );
      expect(porHistorial.ok).toBe(true);

      const enVivo = await ingestInbound(
        { event: eventoVivo(orgId, channelId, "WA-900", "EV-WA-900"), organizationId: orgId, channelId, signatureVerified: true },
        deps,
      );
      expect(enVivo.ok).toBe(true);
      if (enVivo.ok) expect(enVivo.value.isDuplicate).toBe(true);

      const mensajes = await client.db
        .select({ id: schema.messages.id })
        .from(schema.messages)
        .where(and(eq(schema.messages.channelId, channelId), eq(schema.messages.providerMessageId, "WA-900")));
      expect(mensajes).toHaveLength(1);

      const todos = await client.db
        .select({ id: schema.messages.id })
        .from(schema.messages)
        .where(eq(schema.messages.channelId, channelId));
      expect(todos).toHaveLength(1);

      // El evento en vivo queda marcado como procesado: el barrido de reconciliación no lo vuelve a tomar.
      const evento = await client.db
        .select({ processedAt: schema.inboundEvents.processedAt })
        .from(schema.inboundEvents)
        .where(and(eq(schema.inboundEvents.channelId, channelId), eq(schema.inboundEvents.providerEventId, "EV-WA-900")));
      expect(evento).toHaveLength(1);
      expect(evento[0]!.processedAt).not.toBeNull();
    } finally {
      await client.close();
    }
  });

  it("dos eventos en vivo distintos con el mismo id de WhatsApp: el segundo es duplicado", async () => {
    const { client, fixture, deps } = await montar();
    try {
      const { orgId, channelId } = fixture;
      const primero = await ingestInbound(
        { event: eventoVivo(orgId, channelId, "WA-901", "EV-A-WA-901"), organizationId: orgId, channelId, signatureVerified: true },
        deps,
      );
      const segundo = await ingestInbound(
        { event: eventoVivo(orgId, channelId, "WA-901", "EV-B-WA-901"), organizationId: orgId, channelId, signatureVerified: true },
        deps,
      );
      expect(primero.ok && primero.value.isDuplicate).toBe(false);
      expect(segundo.ok).toBe(true);
      if (segundo.ok) expect(segundo.value.isDuplicate).toBe(true);

      const mensajes = await client.db
        .select({ id: schema.messages.id })
        .from(schema.messages)
        .where(and(eq(schema.messages.channelId, channelId), eq(schema.messages.providerMessageId, "WA-901")));
      expect(mensajes).toHaveLength(1);
    } finally {
      await client.close();
    }
  });
});
