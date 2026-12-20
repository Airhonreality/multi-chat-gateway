import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ingestInbound } from "@agency/core";
import type { InboundEventV1 } from "@agency/contracts";
import { DevSecretsPort } from "@agency/mock";
import type { DbClient } from "../src/connection";
import { createLiveContainer, type LiveContainer } from "../src/live-container";
import * as schema from "../src/schema";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/**
 * Unidad 2g (D78) sobre la base: el participante @lid con su teléfono alternativo se guarda con ese teléfono y con su @lid
 * como alias; la búsqueda por teléfono lo encuentra, y un chat individual de ese número usa la misma fila. Se ejecuta sobre
 * PGlite en memoria (openMigrated), nunca sobre la base viva. Datos sintéticos.
 */

const GRUPO = "120363000000000000@g.us";
const LID = "200000000000002@lid";
const PN = "5215500000002@s.whatsapp.net";
const TELEFONO = "+5215500000002";
const DESPUES = "2026-12-18T11:00:00.000Z";
const MAS_TARDE = "2026-12-18T12:00:00.000Z";

describe("participante @lid con teléfono alternativo sobre la base (unidad 2g, D78)", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let c: LiveContainer;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    c = await createLiveContainer({ secrets: new DevSecretsPort(), pglite: client });
  });

  afterEach(async () => {
    await client.close();
  });

  function enGrupo(providerEventId: string, participant: InboundEventV1["participant"], occurredAt: string): InboundEventV1 {
    return {
      schemaVersion: 1,
      organizationId: f.orgId,
      channelId: f.channelId,
      provider: "baileys-gateway",
      providerEventId,
      providerMessageId: `wamid-${providerEventId}`,
      externalContactId: GRUPO,
      contactDisplayName: null,
      occurredAt,
      direction: "inbound",
      content: { type: "text", text: "Hola" },
      participant,
    };
  }

  /** Mensaje en vivo de un chat individual con el JID indicado. */
  function chat(providerEventId: string, externalContactId: string, nombre: string, occurredAt: string): InboundEventV1 {
    return {
      schemaVersion: 1,
      organizationId: f.orgId,
      channelId: f.channelId,
      provider: "baileys-gateway",
      providerEventId,
      providerMessageId: `wamid-${providerEventId}`,
      externalContactId,
      contactDisplayName: nombre,
      occurredAt,
      direction: "inbound",
      content: { type: "text", text: "Hola" },
    };
  }

  /** Ingesta real del núcleo sobre los repositorios de la base. */
  async function ingerir(event: InboundEventV1) {
    const res = await ingestInbound(
      { event, organizationId: f.orgId, channelId: f.channelId, signatureVerified: true },
      { conversations: c.conversations, messages: c.messages, inboundEvents: c.inboundEvents, contacts: c.contacts, uow: c.uow, clock: c.clock, ids: c.ids },
    );
    if (!res.ok) throw new Error(`la ingesta en vivo debía funcionar: ${res.error.code}`);
    return res.value;
  }

  it("(g1) la búsqueda por teléfono encuentra el contacto creado por un participante con alias @lid", async () => {
    await ingerir(enGrupo("grupo-g1", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: Date.parse(DESPUES), alternateJid: PN }, DESPUES));

    const fila = await c.contacts.findByPhoneE164(TELEFONO, f.orgId);
    expect(fila).toMatchObject({ displayName: "Carla Prueba", phoneE164: TELEFONO });
    const alias = await client.db.select().from(schema.contactIdentities).where(eq(schema.contactIdentities.externalId, LID));
    expect(alias).toEqual([expect.objectContaining({ contactId: fila!.id, channelId: f.channelId })]);
  });

  it("(g2) después, un chat individual de ese teléfono usa la misma fila: el alias @lid, el teléfono y el chat apuntan al mismo contacto", async () => {
    await ingerir(enGrupo("grupo-g2", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: Date.parse(DESPUES), alternateJid: PN }, DESPUES));
    const res = await ingerir(chat("ind-g2", PN, "Carla wa", MAS_TARDE));

    const filas = await client.db.select().from(schema.contacts).where(eq(schema.contacts.phoneE164, TELEFONO));
    expect(filas).toHaveLength(1);
    const alias = await client.db.select().from(schema.contactIdentities).where(eq(schema.contactIdentities.externalId, LID));
    expect(alias).toEqual([expect.objectContaining({ contactId: filas[0]!.id })]);
    const conversacion = await c.conversations.findById(res.conversationId!, f.orgId);
    expect(conversacion?.contactId).toBe(filas[0]!.id);
  });
});
