import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import {
  channels,
  contactIdentities,
  contacts,
  conversations,
  createLiveContainer,
  messages,
  openDatabase,
  organizations,
  parseMasterKey,
  type LiveContainer,
} from "@agency/db";
import type { MediaStorageAdapter } from "@agency/media-storage";
import { createHistoryPorts } from "./wiring";
import type { HistoryPorts } from "./ports";
import type { GatewayHistoryContext } from "./gateway-route";

// La ruta solo se prueba en su mapeo de resultados: la autenticación HMAC tiene sus propias pruebas.
const enRuta = vi.hoisted(() => ({ ports: null as HistoryPorts | null, organizationId: "", channelId: "" }));
vi.mock("./gateway-route", async (importOriginal) => {
  const real = await importOriginal<typeof import("./gateway-route")>();
  return {
    ...real,
    withGatewayHistory: async (request: Request, _path: string, handler: (ctx: GatewayHistoryContext) => Promise<Response>) =>
      handler({ ports: enRuta.ports!, organizationId: enRuta.organizationId, channelId: enRuta.channelId, body: await request.json() }),
  };
});

// La ingesta de historial no toca el almacenamiento de medios: basta con un objeto vacío.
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

describe("ingesta de historial: los estados de WhatsApp (status@broadcast) no crean filas", () => {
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

  async function filas() {
    const db = container.client.db;
    return {
      conversaciones: (await db.select().from(conversations)).length,
      contactos: (await db.select().from(contacts)).length,
      identidades: (await db.select().from(contactIdentities)).length,
      mensajes: (await db.select().from(messages)).length,
    };
  }

  it("un evento de historial con status@broadcast no crea conversación, contacto, identidad ni mensaje", async () => {
    const ports = createHistoryPorts({ container, storage: SIN_MEDIOS });
    const result = await ports.ingestHistoryEvent({
      organizationId: orgId,
      channelId,
      event: evento(orgId, channelId, { chatJid: "status@broadcast", senderJid: "573000000000@s.whatsapp.net" }),
    });

    expect(await filas()).toEqual({ conversaciones: 0, contactos: 0, identidades: 0, mensajes: 0 });
    // Se acepta sin error (el gateway no debe reintentarlo) y se indica que se omitió.
    expect(result).toMatchObject({ ok: true, skipped: "estado" });
  });

  it("la ruta POST /api/gateway/events responde ok y skipped para un estado, sin crear filas", async () => {
    enRuta.ports = createHistoryPorts({ container, storage: SIN_MEDIOS });
    enRuta.organizationId = orgId;
    enRuta.channelId = channelId;
    const { POST } = await import("@/app/api/gateway/events/route");
    const cuerpo = { events: [evento(orgId, channelId, { chatJid: "status@broadcast" })] };
    const res = await POST(new Request("http://localhost/api/gateway/events", { method: "POST", body: JSON.stringify(cuerpo) }));

    expect(await filas()).toEqual({ conversaciones: 0, contactos: 0, identidades: 0, mensajes: 0 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      results: [{ providerMessageId: cuerpo.events[0]!.providerMessageId, ok: true, duplicate: false, skipped: "estado" }],
    });
  });

  it("control: un chat individual normal sí crea su conversación y su mensaje", async () => {
    const ports = createHistoryPorts({ container, storage: SIN_MEDIOS });
    const result = await ports.ingestHistoryEvent({ organizationId: orgId, channelId, event: evento(orgId, channelId, {}) });

    expect(result).toMatchObject({ ok: true, duplicate: false });
    expect(await filas()).toEqual({ conversaciones: 1, contactos: 1, identidades: 0, mensajes: 1 });
  });
});
