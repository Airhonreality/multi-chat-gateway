import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const CONV_A = "a0000000-0000-4000-8000-00000000000a";
const CONV_OTRA = "a0000000-0000-4000-8000-0000000000ff";
const CONV_MISSING = "a0000000-0000-4000-8000-0000000000ee";

const requireSession = vi.fn();
vi.mock("@/lib/auth/guard", () => ({
  requireSession: (...args: unknown[]) => requireSession(...args),
}));

const INSTANT = new Date("2026-12-15T14:30:00.000Z");

const conversations = [
  { id: CONV_A, organizationId: ORG, contactId: "c-1", channelId: "ch", identityId: null, version: 1, lastSeq: 1, lastMessageAt: INSTANT, lastInboundAt: INSTANT, unreadCount: 0, automode: "HUMAN", assigneeMembershipId: null, status: "open", createdAt: INSTANT, updatedAt: INSTANT },
  { id: CONV_OTRA, organizationId: OTHER_ORG, contactId: null, channelId: "ch", identityId: null, version: 1, lastSeq: 1, lastMessageAt: INSTANT, lastInboundAt: INSTANT, unreadCount: 0, automode: "HUMAN", assigneeMembershipId: null, status: "open", createdAt: INSTANT, updatedAt: INSTANT },
];

const messages = [
  { id: "m1", organizationId: ORG, conversationId: CONV_A, seq: 1, direction: "inbound", authorType: "contact", contentType: "text", body: "hola", content: { type: "text", text: "hola" }, createdAt: INSTANT },
  { id: "m2", organizationId: ORG, conversationId: CONV_A, seq: 2, direction: "outbound", authorType: "human", contentType: "audio", body: null, content: { type: "media", media: { kind: "audio", voiceNote: true, mimeType: "audio/ogg" } }, createdAt: new Date("2026-12-15T14:31:00Z") },
];

const container = {
  clock: { now: () => INSTANT },
  conversations: {
    listByOrganization: async (org: string) => conversations.filter((c) => c.organizationId === org),
    findById: async (id: string, org: string) => conversations.find((c) => c.id === id && c.organizationId === org) ?? null,
  },
  messages: {
    findByConversation: async (conversationId: string, org: string) =>
      messages.filter((m) => m.conversationId === conversationId && m.organizationId === org),
  },
  contacts: {
    findById: async () => ({ id: "c-1", organizationId: ORG, displayName: "Ana" }),
  },
};

vi.mock("@/lib/runtime", () => ({
  getRuntime: async () => ({ mode: "live", container }),
}));

const { POST } = await import("./route");

const SESSION = { organizationId: ORG, membershipId: "m-1", role: "operador", userId: "u-1" };

function peticion(body: unknown): NextRequest {
  return new Request("http://localhost/api/export/conversations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }) as unknown as NextRequest;
}

async function llamar(body: unknown) {
  return POST(peticion(body));
}

describe("POST /api/export/conversations", () => {
  beforeEach(() => {
    requireSession.mockReset();
    requireSession.mockResolvedValue({ ok: true, session: SESSION });
  });

  it("sin sesión responde 401 y no toca la base", async () => {
    requireSession.mockResolvedValueOnce({
      ok: false,
      response: NextResponse.json({ error: { code: "UNAUTHENTICATED", message: "Sesión requerida" } }, { status: 401 }),
    });
    const res = await llamar({ scope: "all", format: "json" });
    expect(res.status).toBe(401);
  });

  it("usa el permiso de lectura de la bandeja (inbox:read)", async () => {
    await llamar({ scope: "all", format: "json" });
    expect(requireSession).toHaveBeenCalledWith(expect.anything(), "inbox:read");
  });

  it("'todas' en JSON devuelve el archivo como descarga con los contadores", async () => {
    const res = await llamar({ scope: "all", format: "json", timeZone: "America/Bogota" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="exportacion-conversaciones-2026-12-15.json"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-conversaciones-exportadas")).toBe("1");
    expect(res.headers.get("x-mensajes-exportados")).toBe("2");
    expect(res.headers.get("x-conversaciones-no-encontradas")).toBe("0");
    const doc = JSON.parse(await res.text());
    expect(doc.zonaHoraria).toBe("America/Bogota");
    expect(doc.mensajes[0]).toMatchObject({ fecha: "2026-12-15", hora: "09:30:00", tipo: "texto", enviadoPor: "contacto" });
    expect(doc.mensajes[1]).toMatchObject({ tipo: "nota_de_voz", transcripcion: "[transcripción pendiente]" });
  });

  it("'seleccionados' en TXT exporta solo la selección y cuenta los ids que no existen", async () => {
    const res = await llamar({ scope: "selected", conversationIds: [CONV_A, CONV_MISSING], format: "txt" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("content-disposition")).toContain('.txt"');
    expect(res.headers.get("x-conversaciones-no-encontradas")).toBe("1");
    const texto = await res.text();
    expect(texto).toContain("Contacto · texto: hola");
    expect(texto).toContain("Operador · nota de voz: [transcripción pendiente]");
  });

  it("nunca exporta conversaciones de otra organización aunque se pidan por id", async () => {
    const res = await llamar({ scope: "selected", conversationIds: [CONV_OTRA], format: "json" });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-conversaciones-no-encontradas")).toBe("1");
    expect(res.headers.get("x-conversaciones-exportadas")).toBe("0");
    const doc = JSON.parse(await res.text());
    expect(doc.mensajes).toEqual([]);
  });

  it("'seleccionados' sin ids se rechaza con 400", async () => {
    const res = await llamar({ scope: "selected", conversationIds: [], format: "json" });
    expect(res.status).toBe(400);
  });

  it("formato desconocido se rechaza con 400", async () => {
    const res = await llamar({ scope: "all", format: "csv" });
    expect(res.status).toBe(400);
  });

  it("cuerpo que no es JSON se rechaza con 400", async () => {
    const res = await llamar("{no es json");
    expect(res.status).toBe(400);
  });

  it("zona horaria inexistente se rechaza", async () => {
    const res = await llamar({ scope: "all", format: "json", timeZone: "Marte/Olympus" });
    expect(res.status).toBe(422);
  });
});
