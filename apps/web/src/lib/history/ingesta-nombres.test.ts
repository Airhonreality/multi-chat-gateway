import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import {
  channels,
  contacts,
  conversations,
  createLiveContainer,
  openDatabase,
  organizations,
  parseMasterKey,
  type LiveContainer,
} from "@agency/db";
import type { MediaStorageAdapter } from "@agency/media-storage";
import { createHistoryPorts } from "./wiring";

const SIN_MEDIOS = {} as MediaStorageAdapter;

function evento(orgId: string, channelId: string, overrides: Partial<HistoryEventV2>): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: orgId,
    channelId,
    provider: "baileys-gateway",
    providerMessageId: `MSG-${randomUUID()}`,
    chatJid: "573000000000@s.whatsapp.net",
    chatKind: "individual",
    chatDisplayName: null,
    direction: "inbound",
    senderJid: "573000000000@s.whatsapp.net",
    senderDisplayName: null,
    occurredAt: "2026-12-18T10:00:00.000Z",
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: "hola" },
    origin: "history",
    ...overrides,
  };
}

describe("ingesta de historial: un handle nunca se guarda como nombre", () => {
  let container: LiveContainer;
  let orgId: string;
  let channelId: string;

  beforeEach(async () => {
    container = await createLiveContainer({
      pglite: await openDatabase(),
      masterKey: parseMasterKey(randomBytes(32).toString("base64")),
      realMode: true,
    });
    orgId = randomUUID();
    channelId = randomUUID();
    const db = container.client.db;
    await db.insert(organizations).values({ id: orgId, name: "HG", timezone: "Europe/Madrid" });
    await db.insert(channels).values({
      id: channelId,
      organizationId: orgId,
      provider: "baileys-gateway",
      displayName: "Canal de prueba",
      externalAccountId: randomUUID(),
      status: "active",
      capabilities: {},
    });
  }, 60_000);

  afterEach(async () => {
    await container.close();
  }, 60_000);

  async function nombres() {
    const db = container.client.db;
    const [contacto] = await db.select().from(contacts);
    const [conversacion] = await db.select().from(conversations);
    return { contacto: contacto?.displayName, chat: conversacion?.chatDisplayName ?? null };
  }

  it("un evento con nombre '@usuario' no escribe ese nombre ni en el contacto ni en el chat", async () => {
    const ports = createHistoryPorts({ container, storage: SIN_MEDIOS });
    await ports.ingestHistoryEvent({
      organizationId: orgId,
      channelId,
      event: evento(orgId, channelId, { chatDisplayName: "@usuario", senderDisplayName: "@usuario" }),
    });

    expect(await nombres()).toEqual({ contacto: "", chat: null });
  });

  it("control: un nombre real del evento se guarda en el contacto y en el chat", async () => {
    const ports = createHistoryPorts({ container, storage: SIN_MEDIOS });
    await ports.ingestHistoryEvent({
      organizationId: orgId,
      channelId,
      event: evento(orgId, channelId, { chatDisplayName: "Ana García", senderDisplayName: "@usuario" }),
    });

    expect(await nombres()).toEqual({ contacto: "Ana García", chat: "Ana García" });
  });
});
