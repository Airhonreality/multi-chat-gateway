import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ingestInbound } from "@agency/core";
import type { InboundEventV1 } from "@agency/contracts";
import { DevSecretsPort } from "@agency/mock";
import type { DbClient } from "../src/connection";
import { createLiveContainer, type LiveContainer } from "../src/live-container";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/**
 * Unidad 2c (DP2) sobre la base: un nombre que llega en vivo con su rango y su marca entra por el núcleo (ingestInbound) y la
 * base lo compara con la regla de DP2 dentro de contacts.upsert. Se ejecuta sobre PGlite en memoria (openMigrated), nunca
 * sobre la base viva.
 */

const JID = "5215512345678@s.whatsapp.net";
const ANTES = "2026-12-18T09:00:00.000Z";
const DESPUES = "2026-12-18T11:00:00.000Z";

describe("nombre en vivo con rango y marca sobre la base (DP2, unidad 2c)", () => {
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

  function evento(providerEventId: string, over: Partial<InboundEventV1> = {}): InboundEventV1 {
    return {
      schemaVersion: 1,
      organizationId: f.orgId,
      channelId: f.channelId,
      provider: "baileys-gateway",
      providerEventId,
      providerMessageId: `wamid-${providerEventId}`,
      externalContactId: JID,
      contactDisplayName: "Ana wa",
      occurredAt: DESPUES,
      direction: "inbound",
      content: { type: "text", text: "Hola" },
      ...over,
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

  /** Contacto de la conversación, tal como queda guardado en la base. */
  async function contactoDe(conversationId: string) {
    const conv = await c.conversations.findById(conversationId, f.orgId);
    return c.contacts.findById(conv!.contactId!, f.orgId);
  }

  it("una agenda que llega en vivo después de un pushName más reciente gana en la base", async () => {
    const primero = await ingerir(evento("wamid-b1", { contactDisplayName: "Ana wa", occurredAt: DESPUES }));
    await ingerir(
      evento("wamid-b2", {
        contactDisplayName: "Ana agenda",
        contactDisplayNameRango: 3,
        contactDisplayNameMarca: Date.parse(ANTES),
        occurredAt: ANTES,
      }),
    );

    expect(await contactoDe(primero.conversationId!)).toMatchObject({
      displayName: "Ana agenda",
      displayNameRango: 3,
      displayNameMarca: Date.parse(ANTES),
    });
  });

  it("un pushName en vivo más reciente no sustituye a la agenda guardada en la base", async () => {
    const primero = await ingerir(
      evento("wamid-b3", {
        contactDisplayName: "Ana agenda",
        contactDisplayNameRango: 3,
        contactDisplayNameMarca: Date.parse(ANTES),
        occurredAt: ANTES,
      }),
    );
    await ingerir(evento("wamid-b4", { contactDisplayName: "Ana wa", occurredAt: DESPUES }));

    expect(await contactoDe(primero.conversationId!)).toMatchObject({ displayName: "Ana agenda", displayNameRango: 3 });
  });

  it("un mensaje en vivo sin ningún nombre se guarda sin rango ni marca en el contacto", async () => {
    const res = await ingerir(evento("wamid-b5", { contactDisplayName: null }));

    expect(res.isDuplicate).toBe(false);
    expect(await contactoDe(res.conversationId!)).toMatchObject({ displayNameRango: null, displayNameMarca: null });
  });
});
