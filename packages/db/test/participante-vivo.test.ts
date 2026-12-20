import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ingestInbound } from "@agency/core";
import type { InboundEventV1 } from "@agency/contracts";
import { DevSecretsPort } from "@agency/mock";
import type { DbClient } from "../src/connection";
import { createLiveContainer, type LiveContainer } from "../src/live-container";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/**
 * Unidad 2f (D75) sobre la base: el participante de un mensaje de grupo en vivo entra por el núcleo (ingestInbound). La
 * fila del participante se crea con su nombre, la base compara con la regla de DP2 dentro de contacts.upsert (rango, luego
 * marca) y el mensaje guarda su remitente. Se ejecuta sobre PGlite en memoria (openMigrated), nunca sobre la base viva.
 * Datos sintéticos.
 */

const GRUPO = "120363000000000000@g.us";
const PARTICIPANTE = "5215500000002@s.whatsapp.net";
const TELEFONO = "+5215500000002";
const ANTES = "2026-12-18T09:00:00.000Z";
const DESPUES = "2026-12-18T11:00:00.000Z";
const MAS_TARDE = "2026-12-18T12:00:00.000Z";

describe("participante de grupo en vivo sobre la base (DP2, unidad 2f)", () => {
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

  function evento(providerEventId: string, participant: InboundEventV1["participant"], occurredAt: string): InboundEventV1 {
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

  /** Ingesta real del núcleo sobre los repositorios de la base. */
  async function ingerir(event: InboundEventV1) {
    const res = await ingestInbound(
      { event, organizationId: f.orgId, channelId: f.channelId, signatureVerified: true },
      { conversations: c.conversations, messages: c.messages, inboundEvents: c.inboundEvents, contacts: c.contacts, uow: c.uow, clock: c.clock, ids: c.ids },
    );
    if (!res.ok) throw new Error("la ingesta en vivo debía funcionar");
    return res.value;
  }

  /** Fila guardada con el teléfono del participante. */
  async function filaDelParticipante() {
    return c.contacts.findByPhoneE164(TELEFONO, f.orgId);
  }

  it("(h1) la fila del participante se crea con su nombre, su rango y su marca, y el mensaje guarda su remitente", async () => {
    const res = await ingerir(
      evento("grupo-h1", { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: Date.parse(DESPUES) }, DESPUES),
    );

    expect(await filaDelParticipante()).toMatchObject({ displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: Date.parse(DESPUES) });
    expect(await c.messages.findById(res.messageId!, f.orgId)).toMatchObject({ senderJid: PARTICIPANTE, senderDisplayName: "Carla Prueba" });
  });

  it("(h2) en la base, una agenda posterior sustituye al pushName y un pushName más reciente no sustituye a la agenda", async () => {
    await ingerir(evento("grupo-h2a", { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: Date.parse(DESPUES) }, DESPUES));
    await ingerir(evento("grupo-h2b", { jid: PARTICIPANTE, displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: Date.parse(ANTES) }, ANTES));
    expect(await filaDelParticipante()).toMatchObject({ displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: Date.parse(ANTES) });

    const tercero = await ingerir(
      evento("grupo-h2c", { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: Date.parse(MAS_TARDE) }, MAS_TARDE),
    );

    expect(await filaDelParticipante()).toMatchObject({ displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: Date.parse(ANTES) });
    expect(await c.messages.findById(tercero.messageId!, f.orgId)).toMatchObject({ senderJid: PARTICIPANTE, senderDisplayName: "Carla agenda" });
  });
});
