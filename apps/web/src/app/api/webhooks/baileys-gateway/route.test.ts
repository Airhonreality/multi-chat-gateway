import { beforeEach, describe, expect, it, vi } from "vitest";

const ingestInbound = vi.fn();
const findById = vi.fn();

// El paquete del cliente Baileys no figura en las dependencias de apps/web: se sustituye el validador por uno que acepta el sobre.
vi.mock("@agency/channel-baileys-client/protocol", () => ({
  GatewayEnvelope: { safeParse: (data: unknown) => ({ success: true, data }) },
}));
vi.mock("@agency/core", () => ({ ingestInbound: (...args: unknown[]) => ingestInbound(...args) }));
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
    ingestInbound.mockReset();
    ingestInbound.mockResolvedValue({ ok: true });
    findById.mockReset();
    findById.mockResolvedValue({ organizationId: "org-1", channelId: "ch-1" });
  });

  it("un evento de estado responde 200 y no llama a la ingesta (no crea conversación)", async () => {
    const res = await POST(peticion(inbound("status@broadcast")));
    expect(res.status).toBe(200);
    expect(ingestInbound).not.toHaveBeenCalled();
  });

  it("un evento normal sí pasa a la ingesta", async () => {
    const res = await POST(peticion(inbound("34600111222@s.whatsapp.net")));
    expect(res.status).toBe(200);
    expect(ingestInbound).toHaveBeenCalledTimes(1);
  });
});
