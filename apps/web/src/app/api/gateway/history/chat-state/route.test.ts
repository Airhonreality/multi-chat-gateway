import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/log/logger";

const setHistoryStateByChatJid = vi.fn();
const setHistoryStatesByChatJid = vi.fn();
const authenticateGateway = vi.fn();

vi.mock("@/lib/runtime", () => ({
  getRuntime: async () => ({ container: { historyRepo: { setHistoryStateByChatJid, setHistoryStatesByChatJid } } }),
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
    setHistoryStatesByChatJid.mockReset();
    setHistoryStatesByChatJid.mockImplementation(async (_org: string, _canal: string, estados: Array<{ chatJid: string }>) =>
      estados.map((e) => ({ chatJid: e.chatJid, updated: true })),
    );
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

  it("un lote responde { results } por chat, en orden: updated true, o false con motivo sin_conversacion", async () => {
    setHistoryStatesByChatJid.mockResolvedValue([
      { chatJid: "a@s.whatsapp.net", updated: true },
      { chatJid: "ausente@s.whatsapp.net", updated: false },
    ]);
    const res = await POST(
      peticion({
        chats: [
          { chatJid: "a@s.whatsapp.net", state: "complete" },
          { chatJid: "ausente@s.whatsapp.net", state: "partial" },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      results: [
        { chatJid: "a@s.whatsapp.net", updated: true },
        { chatJid: "ausente@s.whatsapp.net", updated: false, motivo: "sin_conversacion" },
      ],
    });
    expect(setHistoryStatesByChatJid).toHaveBeenCalledTimes(1);
    expect(setHistoryStatesByChatJid).toHaveBeenCalledWith("org-1", "ch-1", [
      { chatJid: "a@s.whatsapp.net", state: "complete" },
      { chatJid: "ausente@s.whatsapp.net", state: "partial" },
    ]);
    expect(setHistoryStateByChatJid).not.toHaveBeenCalled();
  });

  it("un lote de 100 chats (el máximo) se acepta; uno de 101 responde 400 sin tocar la base", async () => {
    const cien = Array.from({ length: 100 }, (_, i) => ({ chatJid: `${i}@s.whatsapp.net`, state: "partial" }));
    const ok = await POST(peticion({ chats: cien }));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { results: unknown[] }).results).toHaveLength(100);

    setHistoryStatesByChatJid.mockClear();
    const demasiados = await POST(peticion({ chats: [...cien, { chatJid: "101@s.whatsapp.net", state: "partial" }] }));
    expect(demasiados.status).toBe(400);
    expect(setHistoryStatesByChatJid).not.toHaveBeenCalled();
  });

  it("un lote vacío o con un estado fuera del contrato responde 400 y no toca la base", async () => {
    expect((await POST(peticion({ chats: [] }))).status).toBe(400);
    expect((await POST(peticion({ chats: [{ chatJid: "a@s.whatsapp.net", state: "done" }] }))).status).toBe(400);
    expect(setHistoryStatesByChatJid).not.toHaveBeenCalled();
  });

  it("un fallo de la base en un lote responde 503 para que el gateway lo reintente", async () => {
    setHistoryStatesByChatJid.mockRejectedValueOnce(new Error("base caída"));
    const res = await POST(peticion({ chats: [{ chatJid: "a@s.whatsapp.net", state: "complete" }] }));
    expect(res.status).toBe(503);
    expect(logger.error).toHaveBeenCalledWith("history.gateway.chat_state_failed", expect.objectContaining({ gatewayId: "gw-1" }));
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
