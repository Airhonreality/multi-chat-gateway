import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import { ingestHistoryEvent, ingestInbound, type ContactIdentityRepository } from "../src";
import { channelIdentityId } from "../src/identity";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, inboundEvent, newConversation, withUow } from "./fakes";

const LID = "280293961420929@lid";
const PN = "573126314409@s.whatsapp.net";

/** Identidades alternativas guardadas por (canal, id externo), como la tabla contact_identities. */
class FakeContactIdentities implements ContactIdentityRepository {
  rows = new Map<string, { organizationId: string; contactId: string; channelId: string; externalId: string }>();
  async saveAlias(input: {
    organizationId: string;
    contactId: string;
    channelId: string;
    externalId: string;
    seenAt: Date;
  }): Promise<void> {
    const key = `${input.channelId}|${input.externalId}`;
    if (!this.rows.has(key)) this.rows.set(key, { ...input });
  }
  async findContactIdByExternalId(input: { organizationId: string; channelId: string; externalId: string }): Promise<string | null> {
    return this.rows.get(`${input.channelId}|${input.externalId}`)?.contactId ?? null;
  }
}

function setup(withIdentities = true) {
  const base = emptyPorts();
  const contactIdentities = new FakeContactIdentities();
  // withUow vuelve a enlazar la unidad de trabajo al objeto con el repositorio añadido.
  const ports = withIdentities ? withUow({ ...base, contactIdentities }) : base;
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
  return { ports, deps, contactIdentities };
}

function lidEvent(providerEventId: string, over: Partial<ReturnType<typeof inboundEvent>> = {}) {
  return inboundEvent({
    providerEventId,
    providerMessageId: providerEventId,
    externalContactId: LID,
    alternateContactId: PN,
    contactDisplayName: "L",
    ...over,
  } as Partial<ReturnType<typeof inboundEvent>>);
}

const ingest = (event: ReturnType<typeof inboundEvent>, deps: ReturnType<typeof setup>["deps"]) =>
  ingestInbound({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);

const messagesIn = (ports: ReturnType<typeof setup>["ports"], conversationId: string) =>
  [...ports.messages.items.values()].filter((m) => m.conversationId === conversationId);

describe("ingesta de @lid con mapeo a número", () => {
  it("un @lid con número conocido crea la conversación del número y guarda el @lid como identidad alternativa", async () => {
    const { ports, deps, contactIdentities } = setup();
    const res = await ingest(lidEvent("wamid.LID001"), deps);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const conv = await ports.conversations.findById(res.value.conversationId!, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, PN));
    expect(conv?.identityId).not.toBe(channelIdentityId(ORG, LID));
    expect(messagesIn(ports, conv!.id)).toHaveLength(1);

    const alias = contactIdentities.rows.get(`${CHANNEL}|${LID}`);
    expect(alias?.contactId).toBe(conv?.contactId);
  });

  it("un @lid con número conocido entra en la conversación del número ya existente (la que crea el historial)", async () => {
    const { ports, deps } = setup();
    const numberConv = newConversation({
      id: "b0000000-0000-4000-8000-000000000001",
      contactId: "c0000000-0000-4000-8000-000000000009",
      identityId: channelIdentityId(ORG, PN),
      chatJid: PN,
      lastSeq: 5,
      version: 5,
    });
    await ports.conversations.save(numberConv);

    const res = await ingest(lidEvent("wamid.LID002"), deps);

    expect(res.ok && res.value.conversationId).toBe(numberConv.id);
    expect(messagesIn(ports, numberConv.id)).toHaveLength(1);
    // No se crea hilo aparte para el @lid.
    const lidConv = await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, LID));
    expect(lidConv).toBeNull();
  });

  it("varios mensajes del mismo @lid van a la misma conversación y el alias se guarda una sola vez", async () => {
    const { ports, deps, contactIdentities } = setup();
    const first = await ingest(lidEvent("wamid.LID010"), deps);
    const second = await ingest(lidEvent("wamid.LID011"), deps);

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.value.conversationId).toBe(first.value.conversationId);
    expect(messagesIn(ports, first.value.conversationId!)).toHaveLength(2);
    expect(contactIdentities.rows.size).toBe(1);
  });

  it("sin el repositorio de identidades alternativas enruta igual al número", async () => {
    const { ports, deps } = setup(false);
    const res = await ingest(lidEvent("wamid.LID020"), deps);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const conv = await ports.conversations.findById(res.value.conversationId!, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, PN));
  });
});

describe("ingesta de @lid sin mapeo: comportamiento anterior", () => {
  it("un @lid sin número conocido crea la conversación del propio @lid y no guarda alias", async () => {
    const { ports, deps, contactIdentities } = setup();
    const res = await ingest(lidEvent("wamid.LID100", { alternateContactId: null }), deps);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const conv = await ports.conversations.findById(res.value.conversationId!, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, LID));
    expect(contactIdentities.rows.size).toBe(0);
  });

  it("un @lid sin el campo alternateContactId se trata igual que antes", async () => {
    const { ports, deps, contactIdentities } = setup();
    const event = lidEvent("wamid.LID101");
    delete (event as { alternateContactId?: unknown }).alternateContactId;
    const res = await ingest(event, deps);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const conv = await ports.conversations.findById(res.value.conversationId!, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, LID));
    expect(contactIdentities.rows.size).toBe(0);
  });

  it("un alternateContactId que no es un número de teléfono se ignora", async () => {
    const { ports, deps } = setup();
    const res = await ingest(lidEvent("wamid.LID102", { alternateContactId: "280293961420930@lid" }), deps);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const conv = await ports.conversations.findById(res.value.conversationId!, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, LID));
  });
});

describe("ingesta de @lid con alias ya guardado (sin alternateContactId en el evento)", () => {
  it("un @lid que ya es alias de un número entra en la conversación del número aunque el evento no traiga el número", async () => {
    const { ports, deps, contactIdentities } = setup();
    // 1. Realtime por número: crea el contacto con teléfono y su conversación.
    const first = await ingest(inboundEvent({ providerEventId: "wamid.PN1", providerMessageId: "wamid.PN1", externalContactId: PN } as Partial<ReturnType<typeof inboundEvent>>), deps);
    // 2. Un @lid con el número en el evento: guarda el alias @lid -> contacto del número.
    const second = await ingest(lidEvent("wamid.LID1"), deps);
    expect(first.ok && second.ok).toBe(true);
    expect(contactIdentities.rows.size).toBe(1);
    // 3. Otro @lid del mismo chat sin número en el evento (el gateway no lo resolvió al publicar).
    const third = await ingest(lidEvent("wamid.LID2", { alternateContactId: null } as Partial<ReturnType<typeof inboundEvent>>), deps);
    expect(third.ok).toBe(true);
    if (!first.ok || !third.ok) return;

    expect(ports.conversations.items.size).toBe(1);
    expect(ports.contacts.items.size).toBe(1);
    expect(third.value.conversationId).toBe(first.value.conversationId);
  });
});

describe("historial de @lid con alias ya guardado (sin chatAlternateJid en el evento)", () => {
  it("un evento de historial @lid con alias entra en la conversación del número, no abre otra", async () => {
    const { ports, deps } = setup();
    await ingest(inboundEvent({ providerEventId: "wamid.PN2", providerMessageId: "wamid.PN2", externalContactId: PN } as Partial<ReturnType<typeof inboundEvent>>), deps);
    await ingest(lidEvent("wamid.LID3"), deps);

    const res = await ingestHistoryEvent(
      {
        event: {
          schemaVersion: 2,
          organizationId: ORG,
          channelId: CHANNEL,
          provider: "baileys-gateway",
          providerMessageId: "HIST-LID-SIN-ALT",
          chatJid: LID,
          chatAlternateJid: null,
          chatKind: "individual",
          chatDisplayName: null,
          direction: "inbound",
          senderJid: null,
          senderDisplayName: null,
          occurredAt: new Date(T0.getTime() - 3_600_000).toISOString(),
          quotedProviderMessageId: null,
          editedAt: null,
          deletedAt: null,
          content: { type: "text", text: "Historial sin alias en el evento" },
          origin: "history",
        } as unknown as HistoryEventV2,
        organizationId: ORG,
        channelId: CHANNEL,
        signatureVerified: true,
      },
      deps,
    );
    expect(res.ok).toBe(true);
    expect(ports.conversations.items.size).toBe(1);
    expect(ports.contacts.items.size).toBe(1);
  });
});

describe("ingesta de número de teléfono: sin cambios", () => {
  it("un mensaje de número normal usa su propia identidad aunque traiga alternateContactId", async () => {
    const { ports, deps, contactIdentities } = setup();
    const event = inboundEvent({
      providerEventId: "wamid.PN001",
      providerMessageId: "wamid.PN001",
      externalContactId: PN,
      alternateContactId: LID,
    } as Partial<ReturnType<typeof inboundEvent>>);
    const res = await ingest(event, deps);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const conv = await ports.conversations.findById(res.value.conversationId!, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, PN));
    expect(contactIdentities.rows.size).toBe(0);
  });
});
