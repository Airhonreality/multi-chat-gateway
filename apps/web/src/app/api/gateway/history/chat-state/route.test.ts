import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/log/logger";

const setHistoryStateByChatJid = vi.fn();
const authenticateGateway = vi.fn();

vi.mock("@/lib/runtime", () => ({
  getRuntime: async () => ({ container: { historyRepo: { setHistoryStateByChatJid } } }),
  isLiveContainer: () => true,
}));
vi.mock("@/lib/gateway-auth", () => ({
  authenticateGateway: (...args: unknown[]) => authenticateGateway(...args),
  gatewayAuthErrorResponse: () => new Response(null, { status: 401 }),
}));
vi.mock("@/lib/log/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { POST } = await import("./route");

function peticion(body: unknown, raw?: string): Request {
  return new Request("http://localhost/api/gateway/history/chat-state", {
    method: "POST",
    headers: { "content-type": "application/json", "x-gateway-id": "gw-1" },
    body: raw ?? JSON.stringify(body),
  });
}

describe("gateway history chat-state", () => {
  beforeEach(() => {
    setHistoryStateByChatJid.mockReset();
    setHistoryStateByChatJid.mockResolvedValue(true);
    authenticateGateway.mockReset();
    authenticateGateway.mockImplementation(async (container: unknown) => ({
      container,
      gatewayId: "gw-1",
      organizationId: "org-1",
      channelId: "ch-1",
    }));
  });

  it("un estado válido responde 200 { updated: true } y actualiza la conversación del chat del canal", async () => {
    const res = await POST(peticion({ chatJid: "34600111222@s.whatsapp.net", state: "complete" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: true });
    expect(setHistoryStateByChatJid).toHaveBeenCalledWith("org-1", "ch-1", "34600111222@s.whatsapp.net", "complete");
  });

  it("un chat sin conversación responde 200 { updated: false, motivo } y queda registrado con su causa", async () => {
    setHistoryStateByChatJid.mockResolvedValue(false);
    const res = await POST(peticion({ chatJid: "ausente@s.whatsapp.net", state: "partial" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: false, motivo: "sin_conversacion" });
    expect(logger.warn).toHaveBeenCalledWith("history.gateway.chat_state_sin_conversacion", expect.objectContaining({ gatewayId: "gw-1" }));
  });

  it("un estado fuera del contrato responde 400 y no toca la base", async () => {
    const res = await POST(peticion({ chatJid: "a@s.whatsapp.net", state: "done" }));
    expect(res.status).toBe(400);
    expect(setHistoryStateByChatJid).not.toHaveBeenCalled();
  });

  it("un chatJid vacío responde 400", async () => {
    const res = await POST(peticion({ chatJid: "", state: "complete" }));
    expect(res.status).toBe(400);
    expect(setHistoryStateByChatJid).not.toHaveBeenCalled();
  });

  it("un cuerpo que no es JSON responde 400", async () => {
    const res = await POST(peticion(null, "{no-json"));
    expect(res.status).toBe(400);
    expect(setHistoryStateByChatJid).not.toHaveBeenCalled();
  });

  it("una firma no válida responde 401 sin tocar la base", async () => {
    authenticateGateway.mockRejectedValue(new Error("firma"));
    const res = await POST(peticion({ chatJid: "a@s.whatsapp.net", state: "complete" }));
    expect(res.status).toBe(401);
    expect(setHistoryStateByChatJid).not.toHaveBeenCalled();
  });

  it("un gateway sin canal vinculado responde 409", async () => {
    authenticateGateway.mockImplementation(async (container: unknown) => ({
      container,
      gatewayId: "gw-1",
      organizationId: "org-1",
      channelId: null,
    }));
    const res = await POST(peticion({ chatJid: "a@s.whatsapp.net", state: "complete" }));
    expect(res.status).toBe(409);
    expect(setHistoryStateByChatJid).not.toHaveBeenCalled();
  });
});
