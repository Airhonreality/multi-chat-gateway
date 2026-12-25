import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signGatewayRequest } from "@agency/channel-baileys-client/protocol";
import { createLiveContainer, openDatabase, organizations, parseMasterKey, type LiveContainer } from "@agency/db";
import { conversationChannel, InProcessRealtime } from "@agency/mock";
import type { RealtimeEventV1 } from "@agency/contracts";
import { reregistrarGatewayDesarrollo } from "@/lib/gateway-reregistro";

/*
 * Aviso en tiempo real de los mensajes que llegan por el gateway Baileys (ruta real, contenedor live sobre PGlite).
 * Antes, la ruta llamaba a ingestInbound directamente: persistía el mensaje pero no publicaba message.created ni
 * message.reordered, y la interfaz no se enteraba. Ahora usa el mismo sumidero que la nube (processInboundJob).
 */

const runtime: { container: LiveContainer | null } = { container: null };

vi.mock("@/lib/runtime", () => ({
  getRuntime: async () => ({ container: runtime.container }),
  isLiveContainer: () => true,
}));
vi.mock("@/lib/log/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { POST } = await import("./route");

const PATH = "/api/webhooks/baileys-gateway";
const T0 = new Date("2026-12-20T10:00:00Z");
const GATEWAY_ID = randomUUID();
const ORG_ID = randomUUID();
const SHARED_SECRET = randomBytes(32).toString("base64url");
const CONTACTO = "34600111222@s.whatsapp.net";

/** Registro de avisos: guarda cada publicación con su canal, sin cambiar el comportamiento del bus. */
class BusEspia extends InProcessRealtime {
  readonly publicados: Array<{ channel: string; event: RealtimeEventV1 }> = [];

  override async publish(channel: string, event: RealtimeEventV1): Promise<void> {
    this.publicados.push({ channel, event });
    await super.publish(channel, event);
  }
}

function minuto(n: number): string {
  return new Date(T0.getTime() + n * 60_000).toISOString();
}

/** Entrega un sobre `inbound` firmado con el secreto del gateway, como lo envía apps/gateway-baileys. */
function entregar(event: unknown): Promise<Response> {
  const body = JSON.stringify({ kind: "inbound", event });
  const headers = signGatewayRequest({
    secret: SHARED_SECRET,
    gatewayId: GATEWAY_ID,
    method: "POST",
    path: PATH,
    body,
    timestampMs: Date.now(),
  });
  return POST(new Request(`http://localhost${PATH}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body }));
}

describe("webhook baileys-gateway: aviso en tiempo real de los mensajes entrantes", () => {
  let container: LiveContainer;
  let bus: BusEspia;
  let channelId: string;

  beforeEach(async () => {
    const client = await openDatabase();
    bus = new BusEspia();
    container = await createLiveContainer({
      pglite: client,
      masterKey: parseMasterKey(randomBytes(32).toString("base64")),
      realMode: true,
      clock: { now: () => T0 },
      realtime: bus,
    });
    await client.db.insert(organizations).values({ id: ORG_ID, name: "Organización de prueba" });
    const registro = await reregistrarGatewayDesarrollo(
      { gateways: container.gateways, secretsAdmin: container.secretsAdmin! },
      { organizationId: ORG_ID, membershipId: null, gatewayId: GATEWAY_ID, sharedSecret: SHARED_SECRET, displayName: "Gateway WhatsApp" },
    );
    if (!registro.ok) throw new Error("el re-registro del gateway de prueba falló");
    channelId = registro.channelId;
    runtime.container = container;
  }, 60_000);

  afterEach(async () => {
    runtime.container = null;
    await container.close();
  }, 60_000);

  function evento(providerEventId: string, minutos: number) {
    return {
      schemaVersion: 1,
      organizationId: ORG_ID,
      channelId,
      provider: "baileys-gateway",
      providerEventId,
      providerMessageId: providerEventId,
      externalContactId: CONTACTO,
      contactDisplayName: "Cliente",
      occurredAt: minuto(minutos),
      direction: "inbound",
      content: { type: "text", text: `Mensaje ${providerEventId}` },
    };
  }

  /** Avisos de conversación (canal `conv:`), en el orden de publicación. */
  function avisosDeConversacion() {
    return bus.publicados.filter((p) => p.channel.startsWith("conv:"));
  }

  it("un mensaje nuevo publica message.created en el canal de su conversación", async () => {
    const res = await entregar(evento("E-30", 30));
    expect(res.status).toBe(200);

    const avisos = avisosDeConversacion();
    expect(avisos.map((a) => a.event.type)).toEqual(["message.created"]);
    const messageId = (avisos[0]!.event.payload as { messageId: string }).messageId;
    const mensaje = await container.messages.findById(messageId, ORG_ID);
    expect(avisos[0]!.channel).toBe(conversationChannel(mensaje!.conversationId));
    expect(avisos[0]!.event.seq).toBe(1);
  });

  it("un mensaje que llega fuera de orden publica message.reordered con el seq de cursor", async () => {
    expect((await entregar(evento("E-30", 30))).status).toBe(200);
    expect((await entregar(evento("E-10", 10))).status).toBe(200);

    const avisos = avisosDeConversacion();
    expect(avisos.map((a) => [a.event.type, a.event.seq])).toEqual([
      ["message.created", 1],
      ["message.reordered", 2],
    ]);
  });

  it("repetir el mismo evento de Baileys no publica un segundo aviso", async () => {
    expect((await entregar(evento("E-30", 30))).status).toBe(200);
    expect((await entregar(evento("E-30", 30))).status).toBe(200);

    expect(avisosDeConversacion().map((a) => a.event.type)).toEqual(["message.created"]);
  });

  it("un estado de WhatsApp responde 200 y no publica ningún aviso", async () => {
    const res = await entregar({ ...evento("E-status", 5), externalContactId: "status@broadcast" });
    expect(res.status).toBe(200);
    expect(bus.publicados).toEqual([]);
  });
});
