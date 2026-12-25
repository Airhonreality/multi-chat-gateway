import { beforeEach, describe, expect, it, vi } from "vitest";

const processInboundJob = vi.fn();
const findById = vi.fn();

// El paquete del cliente Baileys no figura en las dependencias de apps/web: se sustituye el validador por uno que acepta el sobre.
vi.mock("@agency/channel-baileys-client/protocol", () => ({
  GatewayEnvelope: { safeParse: (data: unknown) => ({ success: true, data }) },
}));
// La ruta entrega el mensaje al sumidero común (processInboundJob); el resto del paquete sigue siendo real (JobFailedError).
vi.mock("@agency/mock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agency/mock")>()),
  processInboundJob: (...args: unknown[]) => processInboundJob(...args),
}));
vi.mock("@/lib/runtime", () => ({
  getRuntime: async () => ({
    container: { gateways: { findById }, conversations: {}, messages: {}, inboundEvents: {}, contacts: {}, jobs: {}, clock: {}, ids: {}, uow: {} },
  }),
  isLiveContainer: () => true,
}));
vi.mock("@/lib/gateway-auth", () => ({
  authenticateGateway: async () => undefined,
  gatewayAuthErrorResponse: () => new Response(null, { status: 401 }),
}));
vi.mock("@/lib/log/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { POST } = await import("./route");

function inbound(externalContactId: string) {
  return {
    kind: "inbound",
    event: {
      schemaVersion: 1,
      organizationId: "org-1",
      channelId: "ch-1",
      provider: "baileys-gateway",
      providerEventId: "E1",
      providerMessageId: "E1",
      externalContactId,
      contactDisplayName: null,
      occurredAt: "2026-12-15T10:00:00.000Z",
      direction: "inbound",
      content: { type: "text", text: "hola" },
    },
  };
}

function peticion(body: unknown): Request {
  return new Request("http://localhost/api/webhooks/baileys-gateway", {
    method: "POST",
    headers: { "content-type": "application/json", "x-gateway-id": "gw-1" },
    body: JSON.stringify(body),
  });
}

describe("webhook baileys-gateway: estados", () => {
  beforeEach(() => {
    processInboundJob.mockReset();
    processInboundJob.mockResolvedValue({ isDuplicate: false, conversationId: "c-1", messageId: "m-1", seq: 1 });
    findById.mockReset();
    findById.mockResolvedValue({ organizationId: "org-1", channelId: "ch-1" });
  });

  it("un evento de estado responde 200 y no llama a la ingesta (no crea conversación)", async () => {
    const res = await POST(peticion(inbound("status@broadcast")));
    expect(res.status).toBe(200);
    expect(processInboundJob).not.toHaveBeenCalled();
  });

  it("un evento normal sí pasa al sumidero común de ingesta con su clave de conversación", async () => {
    const res = await POST(peticion(inbound("34600111222@s.whatsapp.net")));
    expect(res.status).toBe(200);
    expect(processInboundJob).toHaveBeenCalledTimes(1);
    expect(processInboundJob.mock.calls[0]![1]).toMatchObject({
      conversationKey: "ch-1:34600111222@s.whatsapp.net",
      event: { externalContactId: "34600111222@s.whatsapp.net" },
    });
  });

  it("un fallo de la ingesta responde 503 para que el gateway reintente", async () => {
    const { JobFailedError } = await import("@agency/mock");
    processInboundJob.mockRejectedValueOnce(new JobFailedError({ code: "NOT_FOUND", message: "conversación ausente" }));
    const res = await POST(peticion(inbound("34600111222@s.whatsapp.net")));
    expect(res.status).toBe(503);
  });
});
