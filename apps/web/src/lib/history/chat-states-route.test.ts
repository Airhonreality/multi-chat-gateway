import { describe, expect, it, vi } from "vitest";
import type { HistoryPorts } from "./ports";

/*
 * H5 (web): la ruta POST /api/gateway/chat-states aplica el alcance, traduce el resultado de cada estado y responde 503 si
 * la base no está disponible. La autenticación HMAC la prueba gateway-route; aquí se sustituye por la llamada directa.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const OTRA_ORG = "33333333-3333-4333-8333-333333333333";
const JID = "5215510000001@s.whatsapp.net";

const ctx = vi.hoisted(() => ({ ports: null as unknown }));

vi.mock("./gateway-route", async (importOriginal) => {
  const real = await importOriginal<typeof import("./gateway-route")>();
  return {
    ...real,
    withGatewayHistory: async (request: Request, _path: string, handler: (c: unknown) => Promise<Response>) =>
      handler({ ports: ctx.ports, organizationId: ORG, channelId: CANAL, body: await request.json() }),
  };
});

import { POST } from "@/app/api/gateway/chat-states/route";

function estado(over: Record<string, unknown> = {}) {
  return { schemaVersion: 1, organizationId: ORG, channelId: CANAL, provider: "baileys-gateway", chatJid: JID, archived: true, ...over };
}

function peticion(body: unknown): Request {
  return new Request("http://localhost/api/gateway/chat-states", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function puertos(over: Partial<HistoryPorts> = {}): HistoryPorts {
  return {
    baseDisponible: async () => true,
    registrarEstadoChat: vi.fn(async () => ({ ok: true as const, aplicado: true })),
    ...over,
  } as unknown as HistoryPorts;
}

describe("POST /api/gateway/chat-states", () => {
  it("responde por estado: aplicado true, aplicado false (sin conversación) y código de error", async () => {
    const registrar = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, aplicado: true })
      .mockResolvedValueOnce({ ok: true, aplicado: false })
      .mockResolvedValueOnce({ ok: false, code: "SCOPE_MISMATCH" });
    ctx.ports = puertos({ registrarEstadoChat: registrar } as Partial<HistoryPorts>);
    const res = await POST(peticion({ states: [estado(), estado({ chatJid: "b@s.whatsapp.net" }), estado({ chatJid: "c@s.whatsapp.net" })] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      results: [
        { chatJid: JID, ok: true, aplicado: true },
        { chatJid: "b@s.whatsapp.net", ok: true, aplicado: false },
        { chatJid: "c@s.whatsapp.net", ok: false, code: "SCOPE_MISMATCH" },
      ],
    });
    expect(registrar).toHaveBeenCalledWith({ organizationId: ORG, channelId: CANAL, state: estado() });
  });

  it("rechaza el lote entero (403) si un estado es de otra organización", async () => {
    const registrar = vi.fn();
    ctx.ports = puertos({ registrarEstadoChat: registrar } as Partial<HistoryPorts>);
    const res = await POST(peticion({ states: [estado(), estado({ organizationId: OTRA_ORG })] }));
    expect(res.status).toBe(403);
    expect(registrar).not.toHaveBeenCalled();
  });

  it("responde 503 si la base no está disponible y no escribe", async () => {
    const registrar = vi.fn();
    ctx.ports = puertos({ baseDisponible: async () => false, registrarEstadoChat: registrar } as Partial<HistoryPorts>);
    const res = await POST(peticion({ states: [estado()] }));
    expect(res.status).toBe(503);
    expect(registrar).not.toHaveBeenCalled();
  });

  it("rechaza un cuerpo inválido (400) y un lote vacío", async () => {
    ctx.ports = puertos();
    expect((await POST(peticion({ states: [] }))).status).toBe(400);
    expect((await POST(peticion({ nada: true }))).status).toBe(400);
  });
});
