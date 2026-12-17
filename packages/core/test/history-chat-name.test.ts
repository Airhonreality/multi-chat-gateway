import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import { ingestHistoryEvent, type JobPort, type UseCaseResult } from "../src";
import { channelIdentityId } from "../src/identity";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, newConversation, withUow } from "./fakes";

const PN = "5215512345678@s.whatsapp.net";
const HOUR = 3_600_000;

function historyEvent(over: Partial<HistoryEventV2> = {}): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId: "HIST-NAME-1",
    chatJid: PN,
    chatKind: "individual",
    chatDisplayName: null,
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

function setup() {
  const ports = withUow(emptyPorts());
  const jobPort: JobPort = { async emit() {} };
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds(), jobs: jobPort };
  return { ports, deps };
}

function unwrap<T>(res: UseCaseResult<T>): T {
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

const ingest = (deps: ReturnType<typeof setup>["deps"], event: HistoryEventV2) =>
  ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);

describe("historial: nombre del chat en la conversación", () => {
  it("una conversación nueva guarda el nombre de chat que trae el evento (agenda o chat)", async () => {
    const { ports, deps } = setup();
    const out = unwrap(await ingest(deps, historyEvent({ chatDisplayName: "Ana agenda" })));
    const conv = await ports.conversations.findById(out.conversationId, ORG);
    expect(conv?.chatDisplayName).toBe("Ana agenda");
  });

  it("una conversación existente sin nombre lo recibe del siguiente evento con nombre", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({ id: "b0000000-0000-4000-8000-000000000002", identityId: channelIdentityId(ORG, PN), chatJid: PN }),
    );
    const out = unwrap(await ingest(deps, historyEvent({ chatDisplayName: "Ana agenda", providerMessageId: "HIST-NAME-2" })));
    const conv = await ports.conversations.findById(out.conversationId, ORG);
    expect(conv?.chatDisplayName).toBe("Ana agenda");
  });

  it("un evento sin nombre no borra el nombre ya guardado del chat", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({
        id: "b0000000-0000-4000-8000-000000000003",
        identityId: channelIdentityId(ORG, PN),
        chatJid: PN,
        chatDisplayName: "Ana agenda",
      }),
    );
    const out = unwrap(await ingest(deps, historyEvent({ chatDisplayName: null, providerMessageId: "HIST-NAME-3" })));
    const conv = await ports.conversations.findById(out.conversationId, ORG);
    expect(conv?.chatDisplayName).toBe("Ana agenda");
  });

  it("el nombre de chat del historial rellena un contacto provisional pero no pisa un nombre elegido", async () => {
    const { ports, deps } = setup();
    const conversation = newConversation({
      id: "b0000000-0000-4000-8000-000000000004",
      contactId: "c0000000-0000-4000-8000-00000000000a",
      identityId: channelIdentityId(ORG, PN),
      chatJid: PN,
    });
    await ports.conversations.save(conversation);
    await ports.contacts.upsert({
      id: conversation.contactId,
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
    } as never);
    unwrap(await ingest(deps, historyEvent({ chatDisplayName: "Ana agenda", providerMessageId: "HIST-NAME-4" })));
    expect((await ports.contacts.findById(conversation.contactId, ORG))?.displayName).toBe("Ana agenda");

    await ports.contacts.upsert({ ...((await ports.contacts.findById(conversation.contactId, ORG)) as object), displayName: "Ana Pérez" } as never);
    unwrap(await ingest(deps, historyEvent({ chatDisplayName: "Otro nombre", providerMessageId: "HIST-NAME-5" })));
    expect((await ports.contacts.findById(conversation.contactId, ORG))?.displayName).toBe("Ana Pérez");
  });

  it("un contacto cuyo nombre es un handle '@usuario' recibe el nombre del chat, y un handle entrante no pisa un nombre real", async () => {
    const { ports, deps } = setup();
    const conversation = newConversation({
      id: "b0000000-0000-4000-8000-000000000006",
      contactId: "c0000000-0000-4000-8000-00000000000c",
      identityId: channelIdentityId(ORG, PN),
      chatJid: PN,
    });
    await ports.conversations.save(conversation);
    await ports.contacts.upsert({
      id: conversation.contactId,
      organizationId: ORG,
      displayName: "@usuario",
      phoneE164: null,
      email: null,
      tags: [],
      stageId: null,
      projectId: null,
      segment: "lead",
      notesPinned: null,
      createdAt: T0,
      updatedAt: T0,
    } as never);
    unwrap(await ingest(deps, historyEvent({ chatDisplayName: "Ana agenda", providerMessageId: "HIST-NAME-6" })));
    expect((await ports.contacts.findById(conversation.contactId, ORG))?.displayName).toBe("Ana agenda");

    unwrap(await ingest(deps, historyEvent({ chatDisplayName: "@otro", providerMessageId: "HIST-NAME-7" })));
    expect((await ports.contacts.findById(conversation.contactId, ORG))?.displayName).toBe("Ana agenda");
  });

  it("un duplicado con nombre provisional recibe el nombre real del evento; un nombre elegido no se pisa", async () => {
    const { ports, deps } = setup();
    const conversation = newConversation({
      id: "b0000000-0000-4000-8000-000000000007",
      contactId: "c0000000-0000-4000-8000-00000000000d",
      identityId: channelIdentityId(ORG, PN),
      chatJid: PN,
    });
    await ports.conversations.save(conversation);
    const contact = (displayName: string) =>
      ({
        id: conversation.contactId,
        organizationId: ORG,
        displayName,
        phoneE164: null,
        email: null,
        tags: [],
        stageId: null,
        projectId: null,
        segment: "lead",
        notesPinned: null,
        createdAt: T0,
        updatedAt: T0,
      }) as never;
    await ports.contacts.upsert(contact("@usuario"));
    // Primera llegada: el mensaje se crea. El nombre "(sin nombre)" no sustituye al handle.
    unwrap(await ingest(deps, historyEvent({ providerMessageId: "HIST-DUP-1" })));
    expect((await ports.contacts.findById(conversation.contactId, ORG))?.displayName).toBe("@usuario");

    // Reimportación del mismo mensaje (duplicado) que ya trae el nombre del chat.
    const dup = unwrap(await ingest(deps, historyEvent({ chatDisplayName: "Ana agenda", providerMessageId: "HIST-DUP-1" })));
    expect(dup.isDuplicate).toBe(true);
    expect((await ports.contacts.findById(conversation.contactId, ORG))?.displayName).toBe("Ana agenda");

    // Un nombre elegido a mano no se sustituye por un duplicado posterior.
    await ports.contacts.upsert(contact("Ana Pérez"));
    unwrap(await ingest(deps, historyEvent({ chatDisplayName: "Otro nombre", providerMessageId: "HIST-DUP-1" })));
    expect((await ports.contacts.findById(conversation.contactId, ORG))?.displayName).toBe("Ana Pérez");
  });
});
