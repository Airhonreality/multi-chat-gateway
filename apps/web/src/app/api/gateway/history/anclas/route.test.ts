import { randomBytes, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signGatewayRequest } from "@agency/channel-baileys-client/protocol";
import type { HistoryAnchor } from "@agency/contracts";

const listLastAnchors = vi.fn();
const GATEWAY_ID = randomUUID();
const ORG_ID = randomUUID();
const CHANNEL_ID = randomUUID();
const SECRET = randomBytes(32).toString("base64url");
const PATH = "/api/gateway/history/anclas";

// Contenedor simulado: sirve a la autenticación real (gateways + secretsPort) y a los puertos de historial.
let channelId: string | null = CHANNEL_ID;
let history: { listLastAnchors: typeof listLastAnchors } | undefined;
const container = {
  gateways: {
    findById: async (id: string) =>
      id === GATEWAY_ID ? { id, organizationId: ORG_ID, channelId } : null,
  },
  secretsPort: { get: async () => SECRET },
  get history() {
    return history;
  },
};

vi.mock("@/lib/runtime", () => ({
  getRuntime: async () => ({ container }),
  isLiveContainer: () => true,
}));
vi.mock("@/lib/log/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { GET } = await import("./route");
const { HistoryAnchorsResponse } = await import("@agency/contracts");

function peticion(headers: Record<string, string> = {}, path = PATH): Request {
  return new Request(`http://localhost${path}`, { method: "GET", headers });
}

function peticionFirmada(path = PATH): Request {
  const headers = signGatewayRequest({ secret: SECRET, gatewayId: GATEWAY_ID, method: "GET", path, body: "", timestampMs: Date.now() });
  return peticion(headers, path);
}

const ANCLAS: HistoryAnchor[] = [
  { chatKey: "34600111222@s.whatsapp.net", providerMessageId: "WA-9", occurredAt: "2024-01-02T10:00:00.000Z" },
  { chatKey: "34600333444@s.whatsapp.net", providerMessageId: "WA-4", occurredAt: "2024-01-01T08:30:00.000Z" },
];

describe("gateway history anclas (GET, D115)", () => {
  beforeEach(() => {
    channelId = CHANNEL_ID;
    history = { listLastAnchors };
    listLastAnchors.mockReset();
    listLastAnchors.mockResolvedValue(ANCLAS);
  });

  it("sin firma responde 401 y no consulta la base", async () => {
    const res = await GET(peticion());
    expect(res.status).toBe(401);
    expect(listLastAnchors).not.toHaveBeenCalled();
  });

  it("una firma calculada para otra ruta responde 401", async () => {
    const res = await GET(peticionFirmada("/api/gateway/commands"));
    expect(res.status).toBe(401);
    expect(listLastAnchors).not.toHaveBeenCalled();
  });

  it("con firma válida responde 200 con la forma HistoryAnchorsResponse, sin caché, y consulta el alcance del gateway", async () => {
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({ anclas: ANCLAS });
    expect(HistoryAnchorsResponse.safeParse(body).success).toBe(true);
    expect(listLastAnchors).toHaveBeenCalledTimes(1);
    expect(listLastAnchors).toHaveBeenCalledWith({ organizationId: ORG_ID, channelId: CHANNEL_ID });
  });

  it("sin chats con ancla responde 200 con lista vacía", async () => {
    listLastAnchors.mockResolvedValue([]);
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ anclas: [] });
  });

  it("un gateway sin canal vinculado responde 409 GATEWAY_NOT_LINKED", async () => {
    channelId = null;
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("GATEWAY_NOT_LINKED");
    expect(listLastAnchors).not.toHaveBeenCalled();
  });

  it("sin puertos de historial responde 501 HISTORY_NOT_WIRED", async () => {
    history = undefined;
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(501);
    expect((await res.json()).error.code).toBe("HISTORY_NOT_WIRED");
  });

  it("un fallo de la base responde 503 sin filtrar detalles", async () => {
    listLastAnchors.mockRejectedValue(new Error("base caída"));
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("HISTORY_UNAVAILABLE");
  });

  it("una respuesta que no cumple el contrato (fecha no ISO) responde 503 y no se envía", async () => {
    listLastAnchors.mockResolvedValue([{ chatKey: "a@s.whatsapp.net", providerMessageId: "WA-1", occurredAt: "ayer" }]);
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(503);
    expect(await res.json()).not.toHaveProperty("anclas");
  });
});
