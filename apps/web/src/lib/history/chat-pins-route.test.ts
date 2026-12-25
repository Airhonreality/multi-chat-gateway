import { describe, expect, it, vi } from "vitest";
import type { HistoryPorts } from "./ports";

/*
 * R3 (web): la ruta POST /api/gateway/chat-pins recibe la lista completa de fijados del canal y la aplica con la
 * reconciliación del núcleo. Aplica el alcance, responde 503 si la base no está disponible y no escribe nada con un
 * cuerpo inválido. La autenticación HMAC la prueba gateway-route; aquí se sustituye por la llamada directa.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const OTRA_ORG = "33333333-3333-4333-8333-333333333333";
const JID_A = "5215510000001@s.whatsapp.net";
const JID_B = "5215510000002@s.whatsapp.net";

const ctx = vi.hoisted(() => ({ ports: null as unknown }));

vi.mock("./gateway-route", async (importOriginal) => {
  const real = await importOriginal<typeof import("./gateway-route")>();
  return {
    ...real,
    withGatewayHistory: async (request: Request, _path: string, handler: (c: unknown) => Promise<Response>) =>
      handler({ ports: ctx.ports, organizationId: ORG, channelId: CANAL, body: await request.json() }),
  };
});

import { POST } from "@/app/api/gateway/chat-pins/route";

function cuerpo(over: Record<string, unknown> = {}) {
  return { schemaVersion: 1, organizationId: ORG, channelId: CANAL, provider: "baileys-gateway", pinnedChatJids: [JID_A], ...over };
}

function peticion(body: unknown): Request {
  return new Request("http://localhost/api/gateway/chat-pins", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function puertos(over: Record<string, unknown> = {}): HistoryPorts {
  return {
    baseDisponible: async () => true,
    reconciliarFijados: vi.fn(async () => ({ ok: true as const, desfijados: 1 })),
    ...over,
  } as unknown as HistoryPorts;
}

describe("POST /api/gateway/chat-pins", () => {
  it("aplica la lista completa y responde cuántos fijados se desfijaron", async () => {
    const reconciliar = vi.fn(async () => ({ ok: true as const, desfijados: 2 }));
    ctx.ports = puertos({ reconciliarFijados: reconciliar });
    const res = await POST(peticion(cuerpo({ pinnedChatJids: [JID_A, JID_B] })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ desfijados: 2 });
    expect(reconciliar).toHaveBeenCalledWith({ organizationId: ORG, channelId: CANAL, chatJids: [JID_A, JID_B] });
  });

  it("acepta una lista vacía: WhatsApp no tiene ningún fijado", async () => {
    const reconciliar = vi.fn(async () => ({ ok: true as const, desfijados: 0 }));
    ctx.ports = puertos({ reconciliarFijados: reconciliar });
    const res = await POST(peticion(cuerpo({ pinnedChatJids: [] })));
    expect(res.status).toBe(200);
    expect(reconciliar).toHaveBeenCalledWith({ organizationId: ORG, channelId: CANAL, chatJids: [] });
  });

  it("rechaza la lista (403) si es de otra organización y no escribe", async () => {
    const reconciliar = vi.fn();
    ctx.ports = puertos({ reconciliarFijados: reconciliar });
    const res = await POST(peticion(cuerpo({ organizationId: OTRA_ORG })));
    expect(res.status).toBe(403);
    expect(reconciliar).not.toHaveBeenCalled();
  });

  it("responde 503 si la base no está disponible y no escribe", async () => {
    const reconciliar = vi.fn();
    ctx.ports = puertos({ baseDisponible: async () => false, reconciliarFijados: reconciliar });
    const res = await POST(peticion(cuerpo()));
    expect(res.status).toBe(503);
    expect(reconciliar).not.toHaveBeenCalled();
  });

  it("rechaza un cuerpo inválido (400) sin escribir", async () => {
    const reconciliar = vi.fn();
    ctx.ports = puertos({ reconciliarFijados: reconciliar });
    expect((await POST(peticion({ nada: true }))).status).toBe(400);
    expect((await POST(peticion(cuerpo({ pinnedChatJids: [""] })))).status).toBe(400);
    expect(reconciliar).not.toHaveBeenCalled();
  });
});
