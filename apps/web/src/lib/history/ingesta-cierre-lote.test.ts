import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import { channels, createLiveContainer, messages, openDatabase, organizations, parseMasterKey, conversations, type LiveContainer } from "@agency/db";
import type { MediaStorageAdapter } from "@agency/media-storage";
import { setLogSink } from "@/lib/log/logger";
import { createHistoryPorts } from "./wiring";
import type { HistoryPorts } from "./ports";
import type { GatewayHistoryContext } from "./gateway-route";

// La autenticación HMAC de la ruta tiene sus propias pruebas: aquí se prueba el cierre de lote tras el bucle de eventos.
const enRuta = vi.hoisted(() => ({ ports: null as HistoryPorts | null, organizationId: "", channelId: "" }));
vi.mock("./gateway-route", async (importOriginal) => {
  const real = await importOriginal<typeof import("./gateway-route")>();
  return {
    ...real,
    withGatewayHistory: async (request: Request, _path: string, handler: (ctx: GatewayHistoryContext) => Promise<Response>) =>
      handler({ ports: enRuta.ports!, organizationId: enRuta.organizationId, channelId: enRuta.channelId, body: await request.json() }),
  };
});

const SIN_MEDIOS = {} as MediaStorageAdapter;
const CHAT_A = "573000000000@s.whatsapp.net";
const CHAT_B = "573111111111@s.whatsapp.net";

function evento(orgId: string, channelId: string, overrides: Partial<HistoryEventV2>): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: orgId,
    channelId,
    provider: "baileys-gateway",
    providerMessageId: `MSG-${randomUUID()}`,
    chatJid: CHAT_A,
    chatKind: "individual",
    chatDisplayName: null,
    direction: "inbound",
    senderJid: CHAT_A,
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

async function postLote(eventos: HistoryEventV2[]): Promise<Response> {
  const { POST } = await import("@/app/api/gateway/events/route");
  return POST(new Request("http://localhost/api/gateway/events", { method: "POST", body: JSON.stringify({ events: eventos }) }));
}

describe("cierre de lote de historial en la ruta /api/gateway/events (etapa g, D97)", () => {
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
      provider: "simulated",
      displayName: "Canal de prueba",
      externalAccountId: randomUUID(),
      status: "active",
      capabilities: {},
    });
    enRuta.ports = createHistoryPorts({ container, storage: SIN_MEDIOS });
    enRuta.organizationId = orgId;
    enRuta.channelId = channelId;
  });

  afterEach(async () => {
    setLogSink();
    await container.close();
  }, 60_000);

  /** IDs de mensaje de un chat ordenados por seq (orden de la base). */
  async function ordenDelChat(chatJid: string): Promise<string[]> {
    const db = container.client.db;
    const filasMensajes = await db
      .select({ seq: messages.seq, providerMessageId: messages.providerMessageId, conversationId: messages.conversationId })
      .from(messages);
    const chats = await db.select({ id: conversations.id, chatJid: conversations.chatJid }).from(conversations);
    const id = chats.find((c) => c.chatJid === chatJid)?.id;
    return filasMensajes
      .filter((m) => m.conversationId === id)
      .sort((a, b) => Number(a.seq) - Number(b.seq))
      .map((m) => m.providerMessageId ?? "");
  }

  it("tras el lote, el orden de cada chat sigue la hora del mensaje y no la llegada", async () => {
    // Llegan desordenados: el de las 10:00 primero, luego el de las 09:00 y el de las 11:00.
    const lote = [
      evento(orgId, channelId, { providerMessageId: "P-10", occurredAt: "2026-12-18T10:00:00.000Z" }),
      evento(orgId, channelId, { providerMessageId: "P-09", occurredAt: "2026-12-18T09:00:00.000Z" }),
      evento(orgId, channelId, { providerMessageId: "P-11", occurredAt: "2026-12-18T11:00:00.000Z" }),
      evento(orgId, channelId, { chatJid: CHAT_B, senderJid: CHAT_B, providerMessageId: "B-1", occurredAt: "2026-12-18T08:00:00.000Z" }),
    ];

    const res = await postLote(lote);

    expect(res.status).toBe(200);
    expect(await ordenDelChat(CHAT_A)).toEqual(["P-09", "P-10", "P-11"]);
    expect(await ordenDelChat(CHAT_B)).toEqual(["B-1"]);
  });

  it("repetir el mismo lote no cambia el orden ni la hora del último mensaje", async () => {
    const lote = [
      evento(orgId, channelId, { providerMessageId: "R-10", occurredAt: "2026-12-18T10:00:00.000Z" }),
      evento(orgId, channelId, { providerMessageId: "R-09", occurredAt: "2026-12-18T09:00:00.000Z" }),
    ];
    await postLote(lote);
    const antes = await ordenDelChat(CHAT_A);

    const res = await postLote(lote);

    expect(res.status).toBe(200);
    const cuerpo = (await res.json()) as { results: Array<{ duplicate?: boolean }> };
    expect(cuerpo.results.every((r) => r.duplicate === true)).toBe(true);
    expect(await ordenDelChat(CHAT_A)).toEqual(antes);
    expect(antes).toEqual(["R-09", "R-10"]);
  });

  it("un lote solo de estados no crea chats y no falla el cierre", async () => {
    const res = await postLote([evento(orgId, channelId, { chatJid: "status@broadcast", senderJid: CHAT_A })]);

    expect(res.status).toBe(200);
    expect(await ordenDelChat(CHAT_A)).toEqual([]);
  });

  it("si el cierre del lote lanza, la respuesta sigue en 200 con results y los mensajes quedan guardados", async () => {
    enRuta.ports = {
      ...enRuta.ports!,
      cerrarLoteHistorial: async () => {
        throw new Error("cierre roto");
      },
    };

    const res = await postLote([evento(orgId, channelId, { providerMessageId: "F-10", occurredAt: "2026-12-18T10:00:00.000Z" })]);

    expect(res.status).toBe(200);
    const cuerpo = (await res.json()) as { results: Array<{ providerMessageId: string; ok: boolean }> };
    expect(cuerpo.results).toEqual([expect.objectContaining({ providerMessageId: "F-10", ok: true })]);
    expect(await ordenDelChat(CHAT_A)).toEqual(["F-10"]);
  });

  it("un chat que no existe se registra con su id y su código, y el cierre no lanza", async () => {
    const lineas = capturarLog();
    const chat = randomUUID();
    const ports = createHistoryPorts({ container, storage: SIN_MEDIOS });

    await expect(ports.cerrarLoteHistorial({ organizationId: orgId, conversationIds: [chat] })).resolves.toBeUndefined();

    expect(lineas.find((l) => l.msg === "history.batch.close_chat_failed")).toMatchObject({
      conversationId: chat,
      code: "NOT_FOUND",
    });
  });

  it("si la escritura de un chat lanza, el cierre no lanza y el chat se registra con código UNEXPECTED", async () => {
    const lineas = capturarLog();
    const chat = randomUUID();
    const contenedorRoto = {
      ...container,
      uow: {
        run: async () => {
          throw new Error("base caída");
        },
      },
    } as unknown as LiveContainer;
    const ports = createHistoryPorts({ container: contenedorRoto, storage: SIN_MEDIOS });

    await expect(ports.cerrarLoteHistorial({ organizationId: orgId, conversationIds: [chat] })).resolves.toBeUndefined();

    expect(lineas.find((l) => l.msg === "history.batch.close_chat_failed")).toMatchObject({
      conversationId: chat,
      code: "UNEXPECTED",
    });
  });

  /** Hace que la ingesta de un evento concreto lance `error`; el resto de eventos siguen su curso normal. */
  function ingestaQueFallaCon(providerMessageId: string, error: unknown): void {
    const original = enRuta.ports!;
    enRuta.ports = {
      ...original,
      ingestHistoryEvent: async (entrada) => {
        if (entrada.event.providerMessageId === providerMessageId) throw error;
        return original.ingestHistoryEvent(entrada);
      },
    };
  }

  it("un evento con error no transitorio: el lote responde 200, el resto se ingiere y el fallido sale con ok:false y code INTERNAL (D102)", async () => {
    const lineas = capturarLog();
    ingestaQueFallaCon("X-MID", new TypeError("mensaje que siempre falla"));
    const lote = [
      evento(orgId, channelId, { providerMessageId: "A-10", occurredAt: "2026-12-18T10:00:00.000Z" }),
      evento(orgId, channelId, { providerMessageId: "X-MID", occurredAt: "2026-12-18T09:30:00.000Z" }),
      evento(orgId, channelId, { chatJid: CHAT_B, senderJid: CHAT_B, providerMessageId: "B-1", occurredAt: "2026-12-18T08:00:00.000Z" }),
    ];

    const res = await postLote(lote);

    expect(res.status).toBe(200);
    const cuerpo = (await res.json()) as { results: Array<{ providerMessageId: string; ok: boolean; code?: string }> };
    expect(cuerpo.results.find((r) => r.providerMessageId === "X-MID")).toMatchObject({ ok: false, code: "INTERNAL" });
    expect(cuerpo.results.filter((r) => r.providerMessageId !== "X-MID").every((r) => r.ok)).toBe(true);
    expect(await ordenDelChat(CHAT_A)).toEqual(["A-10"]);
    expect(await ordenDelChat(CHAT_B)).toEqual(["B-1"]);
    expect(lineas.find((l) => l.msg === "history.event.failed")).toMatchObject({ providerMessageId: "X-MID", error: "TypeError" });
  });

  it("el cierre sigue cerrando los chats ingeridos aunque otro evento del mismo chat falle", async () => {
    ingestaQueFallaCon("X-MID", new TypeError("mensaje que siempre falla"));
    // Llegan P-10, luego el que falla y luego P-09: el cierre debe dejar P-09 antes que P-10.
    const lote = [
      evento(orgId, channelId, { providerMessageId: "P-10", occurredAt: "2026-12-18T10:00:00.000Z" }),
      evento(orgId, channelId, { providerMessageId: "X-MID", occurredAt: "2026-12-18T09:30:00.000Z" }),
      evento(orgId, channelId, { providerMessageId: "P-09", occurredAt: "2026-12-18T09:00:00.000Z" }),
    ];

    const res = await postLote(lote);

    expect(res.status).toBe(200);
    expect(await ordenDelChat(CHAT_A)).toEqual(["P-09", "P-10"]);
  });

  /** Captura las líneas del logger de la prueba (ya redactadas, con `msg` y los campos). */
  function capturarLog(): Array<Record<string, unknown>> {
    const lineas: Array<Record<string, unknown>> = [];
    setLogSink((_nivel, linea) => {
      lineas.push(JSON.parse(linea) as Record<string, unknown>);
    });
    return lineas;
  }
});

describe("base cerrada durante un apagado: la ruta sondea la base antes de ingerir (D102)", () => {
  async function contenedorNuevo(): Promise<LiveContainer> {
    return createLiveContainer({
      pglite: await openDatabase(),
      masterKey: parseMasterKey(randomBytes(32).toString("base64")),
      realMode: true,
    });
  }

  it("el cableado da la base por abierta y, tras cerrarla, por no disponible", async () => {
    const container = await contenedorNuevo();
    const ports = createHistoryPorts({ container, storage: SIN_MEDIOS });

    expect(await ports.baseDisponible()).toBe(true);
    // Se cierra el cliente y no el contenedor: así no hay un segundo cierre al terminar la prueba.
    await container.client.close();
    expect(await ports.baseDisponible()).toBe(false);
  });

  it("con la base cerrada, el lote responde 503 y no llega a ingerir ningún evento", async () => {
    const container = await contenedorNuevo();
    const ports = createHistoryPorts({ container, storage: SIN_MEDIOS });
    const ingesta = vi.fn(ports.ingestHistoryEvent);
    enRuta.ports = { ...ports, ingestHistoryEvent: ingesta };
    enRuta.organizationId = randomUUID();
    enRuta.channelId = randomUUID();
    await container.client.close();

    const res = await postLote([evento(enRuta.organizationId, enRuta.channelId, { providerMessageId: "C-1" })]);

    expect(res.status).toBe(503);
    expect(ingesta).not.toHaveBeenCalled();
  });
});
