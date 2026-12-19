import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import {
  channels,
  createLiveContainer,
  messages,
  openDatabase,
  organizations,
  parseMasterKey,
  type LiveContainer,
} from "@agency/db";
import type { MediaStorageAdapter } from "@agency/media-storage";
import { createHistoryPorts } from "./wiring";

const SIN_MEDIOS = {} as MediaStorageAdapter;
const SHA = "d".repeat(64);

/** Medio como lo publica el gateway: primero pendiente (sin objeto ni motivo) y después resuelto con la misma clave. */
function evento(
  orgId: string,
  channelId: string,
  media: { objectKey?: string | null; unavailableReason?: string | null },
): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: orgId,
    channelId,
    provider: "baileys-gateway",
    providerMessageId: "IMG-PERSISTIDA",
    chatJid: "573000000000@s.whatsapp.net",
    chatKind: "individual",
    chatDisplayName: "Ana García",
    direction: "inbound",
    senderJid: "573000000000@s.whatsapp.net",
    senderDisplayName: null,
    occurredAt: "2026-12-18T10:00:00.000Z",
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: {
      type: "media",
      media: {
        kind: "image",
        mimeType: "image/jpeg",
        fileName: null,
        fileSize: 1234,
        sha256: SHA,
        objectKey: null,
        voiceNote: false,
        unavailableReason: null,
        caption: "Plano",
        ...media,
      },
    } as HistoryEventV2["content"],
    origin: "history",
  };
}

describe("ingesta de historial: el medio resuelto llega a la base en el duplicado", () => {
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

  async function contenidoGuardado(): Promise<{ objectKey: string | null; unavailableReason: string | null }> {
    const [fila] = await container.client.db.select().from(messages);
    return (fila!.content as { media: { objectKey: string | null; unavailableReason: string | null } }).media;
  }

  it("el mensaje pendiente se completa en la base cuando llega la versión con objeto", async () => {
    const ports = createHistoryPorts({ container, storage: SIN_MEDIOS });
    const objectKey = `media/${orgId}/${SHA}`;

    await ports.ingestHistoryEvent({ organizationId: orgId, channelId, event: evento(orgId, channelId, {}) });
    expect((await contenidoGuardado()).objectKey).toBeNull();

    const res = await ports.ingestHistoryEvent({ organizationId: orgId, channelId, event: evento(orgId, channelId, { objectKey }) });

    expect(res).toMatchObject({ ok: true, duplicate: true });
    expect((await contenidoGuardado()).objectKey).toBe(objectKey);
    expect((await container.client.db.select().from(messages)).length).toBe(1);
  });

  it("el mensaje pendiente se completa con el motivo cuando llega la versión no disponible (sin objeto)", async () => {
    const ports = createHistoryPorts({ container, storage: SIN_MEDIOS });

    await ports.ingestHistoryEvent({ organizationId: orgId, channelId, event: evento(orgId, channelId, {}) });
    expect(await contenidoGuardado()).toMatchObject({ objectKey: null, unavailableReason: null });

    const res = await ports.ingestHistoryEvent({
      organizationId: orgId,
      channelId,
      event: evento(orgId, channelId, { unavailableReason: "telefono_sin_medio" }),
    });

    expect(res).toMatchObject({ ok: true, duplicate: true });
    expect(await contenidoGuardado()).toMatchObject({ objectKey: null, unavailableReason: "telefono_sin_medio" });
    expect((await container.client.db.select().from(messages)).length).toBe(1);
  });

  it("un motivo genérico guardado (error_descarga) se sustituye en la base por sin_url_en_historial", async () => {
    const ports = createHistoryPorts({ container, storage: SIN_MEDIOS });

    await ports.ingestHistoryEvent({ organizationId: orgId, channelId, event: evento(orgId, channelId, {}) });
    await ports.ingestHistoryEvent({
      organizationId: orgId,
      channelId,
      event: evento(orgId, channelId, { unavailableReason: "error_descarga" }),
    });
    expect(await contenidoGuardado()).toMatchObject({ objectKey: null, unavailableReason: "error_descarga" });

    const res = await ports.ingestHistoryEvent({
      organizationId: orgId,
      channelId,
      event: evento(orgId, channelId, { unavailableReason: "sin_url_en_historial" }),
    });

    expect(res).toMatchObject({ ok: true, duplicate: true });
    expect(await contenidoGuardado()).toMatchObject({ objectKey: null, unavailableReason: "sin_url_en_historial" });
    expect((await container.client.db.select().from(messages)).length).toBe(1);
  });
});
