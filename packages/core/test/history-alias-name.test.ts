import { describe, expect, it } from "vitest";
import type { ContactIdentityRepository } from "../src";
import type { HistoryEventV2 } from "@agency/contracts";
import { ingestHistoryEvent, type JobPort, type UseCaseResult } from "../src";
import { channelIdentityId } from "../src/identity";
import {
  CHANNEL,
  FixedClock,
  ORG,
  SequentialIds,
  T0,
  emptyPorts,
  newConversation,
  withUow,
} from "./fakes";

const LID = "280293961420929@lid";
const PN = "573126314409@s.whatsapp.net";
const HOUR = 3_600_000;

function historyEvent(over: Partial<HistoryEventV2> = {}): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId: "HIST-ALIAS-1",
    chatJid: PN,
    chatKind: "individual",
    chatDisplayName: "Lucía Martínez",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() - 3 * HOUR).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: "Hola" },
    origin: "history",
    ...over,
  };
}

/** Identidades alternativas guardadas por (canal, id externo), como la tabla contact_identities. */
class FakeContactIdentities implements ContactIdentityRepository {
  rows = new Map<string, { contactId: string; externalId: string }>();
  async saveAlias(input: { contactId: string; channelId: string; externalId: string }): Promise<void> {
    const key = `${input.channelId}|${input.externalId}`;
    if (!this.rows.has(key)) this.rows.set(key, { contactId: input.contactId, externalId: input.externalId });
  }
}

function setup(withIdentities = false) {
  const base = emptyPorts();
  const contactIdentities = new FakeContactIdentities();
  const ports = withIdentities ? withUow({ ...base, contactIdentities }) : base;
  const jobPort: JobPort = { async emit() {} };
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds(), jobs: jobPort };
  return { ports, deps, contactIdentities };
}

type Deps = ReturnType<typeof setup>["deps"];

function ingest(deps: Deps, event: unknown) {
  return ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);
}

function unwrap<T>(res: UseCaseResult<T>): T {
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

describe("historial: identidad @lid vs número", () => {
  it("un chat @lid con alias de número entra en la conversación del número ya existente", async () => {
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

    const out = unwrap(await ingest(deps, historyEvent({ chatJid: LID, chatAlternateJid: PN })));

    expect(out.conversationId).toBe(numberConv.id);
    expect(out.isDuplicate).toBe(false);
    expect(await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, LID))).toBeNull();
  });

  it("un chat @lid sin alias conserva la identidad del @lid", async () => {
    const { ports, deps } = setup();
    const out = unwrap(await ingest(deps, historyEvent({ chatJid: LID })));

    const conv = await ports.conversations.findById(out.conversationId, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, LID));
  });

  it("un chat por número con alias @lid conserva la identidad del número (el número es el canónico)", async () => {
    const { ports, deps } = setup();
    const out = unwrap(await ingest(deps, historyEvent({ chatJid: PN, chatAlternateJid: LID })));

    const conv = await ports.conversations.findById(out.conversationId, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, PN));
  });

  it("un chat @lid con alias crea la conversación del número y guarda el @lid como identidad alternativa", async () => {
    const { ports, deps, contactIdentities } = setup(true);
    const out = unwrap(await ingest(deps, historyEvent({ chatJid: LID, chatAlternateJid: PN })));

    const conv = await ports.conversations.findById(out.conversationId, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, PN));
    expect(contactIdentities.rows.get(`${CHANNEL}|${LID}`)?.contactId).toBe(conv?.contactId);
  });

  it("un alias que no es de teléfono (@s.whatsapp.net) no cambia la identidad", async () => {
    const { ports, deps } = setup();
    const out = unwrap(await ingest(deps, historyEvent({ chatJid: LID, chatAlternateJid: "otro@lid" })));

    const conv = await ports.conversations.findById(out.conversationId, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, LID));
  });
});

describe("historial: nombre del contacto", () => {
  async function contactNameFor(event: HistoryEventV2): Promise<string> {
    const { ports, deps } = setup();
    const out = unwrap(await ingest(deps, event));
    const conv = await ports.conversations.findById(out.conversationId, ORG);
    const contact = await ports.contacts.findById(conv!.contactId, ORG);
    return contact!.displayName;
  }

  it("usa el nombre del chat cuando existe", async () => {
    expect(await contactNameFor(historyEvent({ chatDisplayName: "Lucía Martínez" }))).toBe("Lucía Martínez");
  });

  it("sin nombre de chat, usa el pushName del remitente en un chat individual entrante", async () => {
    const name = await contactNameFor(
      historyEvent({ chatDisplayName: null, direction: "inbound", senderDisplayName: "Ana Pérez" }),
    );
    expect(name).toBe("Ana Pérez");
  });

  it("sin nombre de chat ni pushName, no usa el JID como nombre", async () => {
    const name = await contactNameFor(historyEvent({ chatDisplayName: null, senderDisplayName: null }));
    expect(name).not.toBe(PN);
    expect(name).not.toContain("@");
    expect(name).toBe("(sin nombre)");
  });

  it("en un grupo, el pushName del participante no es el nombre del grupo", async () => {
    const group = "120363000000000000@g.us";
    const name = await contactNameFor(
      historyEvent({
        chatJid: group,
        chatKind: "group",
        chatDisplayName: null,
        direction: "inbound",
        senderJid: "573100000000@s.whatsapp.net",
        senderDisplayName: "Pedro",
      }),
    );
    expect(name).toBe("(sin nombre)");
  });

  it("un mensaje saliente sin nombre de chat no toma ningún nombre del remitente", async () => {
    const name = await contactNameFor(
      historyEvent({ chatDisplayName: null, direction: "outbound", senderJid: null, senderDisplayName: null }),
    );
    expect(name).toBe("(sin nombre)");
  });
});

describe("historial: teléfono y nombre del contacto de una conversación existente", () => {
  it("un chat por número existente con contacto '(sin nombre)' recibe el nombre del chat y el teléfono", async () => {
    const { ports, deps } = setup();
    const contactId = "c0000000-0000-4000-8000-000000000021";
    await ports.conversations.save(
      newConversation({
        id: "b0000000-0000-4000-8000-000000000021",
        contactId,
        identityId: channelIdentityId(ORG, PN),
        chatJid: PN,
        lastSeq: 5,
        version: 5,
      }),
    );
    await ports.contacts.upsert({
      id: contactId,
      organizationId: ORG,
      displayName: "(sin nombre)",
      phoneE164: null,
      email: null,
      tags: [],
      stageId: null,
      projectId: null,
      segment: "lead",
      notesPinned: null,
      createdAt: T0,
      updatedAt: T0,
    });

    unwrap(await ingest(deps, historyEvent({ chatJid: PN, chatDisplayName: "Lucía Martínez" })));

    const saved = ports.contacts.items.get(contactId);
    expect(saved?.displayName).toBe("Lucía Martínez");
    expect(saved?.phoneE164).toBe("+573126314409");
  });

  it("un chat sin nombre conocido deja el contacto como estaba", async () => {
    const { ports, deps } = setup();
    const contactId = "c0000000-0000-4000-8000-000000000022";
    await ports.conversations.save(
      newConversation({
        id: "b0000000-0000-4000-8000-000000000022",
        contactId,
        identityId: channelIdentityId(ORG, PN),
        chatJid: PN,
        lastSeq: 5,
        version: 5,
      }),
    );
    await ports.contacts.upsert({
      id: contactId,
      organizationId: ORG,
      displayName: "(sin nombre)",
      phoneE164: null,
      email: null,
      tags: [],
      stageId: null,
      projectId: null,
      segment: "lead",
      notesPinned: null,
      createdAt: T0,
      updatedAt: T0,
    });

    unwrap(await ingest(deps, historyEvent({ chatJid: PN, chatDisplayName: null, direction: "outbound" })));

    expect(ports.contacts.items.get(contactId)?.displayName).toBe("(sin nombre)");
  });
});
