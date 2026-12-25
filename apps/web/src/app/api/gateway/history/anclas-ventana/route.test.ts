import { randomBytes, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signGatewayRequest } from "@agency/channel-baileys-client/protocol";
import type { HistoryWindowAnchor } from "@agency/contracts";

const listWindowAnchors = vi.fn();
const GATEWAY_ID = randomUUID();
const ORG_ID = randomUUID();
const CHANNEL_ID = randomUUID();
const SECRET = randomBytes(32).toString("base64url");
const PATH = "/api/gateway/history/anclas-ventana";
const DESDE = "2026-12-19T05:00:00.000Z";

// Contenedor simulado: sirve a la autenticación real (gateways + secretsPort) y a los puertos de historial.
let channelId: string | null = CHANNEL_ID;
let history: { listWindowAnchors: typeof listWindowAnchors } | undefined;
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
const { HistoryWindowAnchorsResponse } = await import("@agency/contracts");

function peticion(headers: Record<string, string> = {}, path = PATH): Request {
  return new Request(`http://localhost${path}`, { method: "GET", headers });
}

/** La firma cubre solo la ruta (sin query): el gateway firma PATH y añade `?desde=` al enviar. */
function peticionFirmada(query = `?desde=${encodeURIComponent(DESDE)}`): Request {
  const headers = signGatewayRequest({ secret: SECRET, gatewayId: GATEWAY_ID, method: "GET", path: PATH, body: "", timestampMs: Date.now() });
  return peticion(headers, `${PATH}${query}`);
}

const ANCLAS: HistoryWindowAnchor[] = [
  { chatKey: "34600111222@s.whatsapp.net", providerMessageId: "WA-9", occurredAt: "2026-12-19T06:00:00.000Z", fromMe: false, senderJid: null },
  { chatKey: "120363000000000000@g.us", providerMessageId: "WA-4", occurredAt: "2026-12-20T08:30:00.000Z", fromMe: true, senderJid: null },
];

describe("gateway history anclas-ventana (GET, disparador manual)", () => {
  beforeEach(() => {
    channelId = CHANNEL_ID;
    history = { listWindowAnchors };
    listWindowAnchors.mockReset();
    listWindowAnchors.mockResolvedValue(ANCLAS);
  });

  it("sin firma responde 401 y no consulta la base", async () => {
    const res = await GET(peticion({}, `${PATH}?desde=${encodeURIComponent(DESDE)}`));
    expect(res.status).toBe(401);
    expect(listWindowAnchors).not.toHaveBeenCalled();
  });

  it("con firma válida responde 200 con la forma HistoryWindowAnchorsResponse, sin caché, y pasa desde como instante", async () => {
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({ anclas: ANCLAS });
    expect(HistoryWindowAnchorsResponse.safeParse(body).success).toBe(true);
    expect(listWindowAnchors).toHaveBeenCalledTimes(1);
    expect(listWindowAnchors).toHaveBeenCalledWith({ organizationId: ORG_ID, channelId: CHANNEL_ID, desde: new Date(DESDE) });
  });

  it("sin el parámetro desde o con una fecha no ISO responde 400 y no consulta la base", async () => {
    const sinParametro = await GET(peticionFirmada(""));
    expect(sinParametro.status).toBe(400);
    const noIso = await GET(peticionFirmada("?desde=ayer"));
    expect(noIso.status).toBe(400);
    expect((await noIso.json()).error.code).toBe("PARAMETRO_INVALIDO");
    expect(listWindowAnchors).not.toHaveBeenCalled();
  });

  it("sin chats con mensajes desde la fecha responde 200 con lista vacía", async () => {
    listWindowAnchors.mockResolvedValue([]);
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ anclas: [] });
  });

  it("un gateway sin canal vinculado responde 409 GATEWAY_NOT_LINKED", async () => {
    channelId = null;
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("GATEWAY_NOT_LINKED");
    expect(listWindowAnchors).not.toHaveBeenCalled();
  });

  it("un fallo de la base responde 503 sin filtrar detalles", async () => {
    listWindowAnchors.mockRejectedValue(new Error("base caída"));
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("HISTORY_UNAVAILABLE");
  });

  it("una respuesta que no cumple el contrato (fecha no ISO) responde 503 y no se envía", async () => {
    listWindowAnchors.mockResolvedValue([{ chatKey: "a@s.whatsapp.net", providerMessageId: "WA-1", occurredAt: "ayer", fromMe: false, senderJid: null }]);
    const res = await GET(peticionFirmada());
    expect(res.status).toBe(503);
    expect(await res.json()).not.toHaveProperty("anclas");
  });
});
