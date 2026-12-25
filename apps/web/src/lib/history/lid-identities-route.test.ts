import { describe, expect, it, vi } from "vitest";
import type { HistoryPorts } from "./ports";

/*
 * Sesión 3 (web): la ruta POST /api/gateway/lid-identities recibe los pares teléfono ↔ @lid del almacén de Baileys y los
 * aplica con el caso de uso del núcleo. Aplica el alcance, responde 503 si la base no está disponible, valida el contrato
 * (un @lid debe terminar en @lid) y no escribe nada con un cuerpo inválido. La autenticación HMAC la prueba gateway-route;
 * aquí se sustituye por la llamada directa.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const OTRA_ORG = "33333333-3333-4333-8333-333333333333";
const PN_A = "5215510000001@s.whatsapp.net";
const LID_A = "280293961420929@lid";
const PN_B = "5215510000002@s.whatsapp.net";
const LID_B = "100000000000001@lid";

const ctx = vi.hoisted(() => ({ ports: null as unknown }));

vi.mock("./gateway-route", async (importOriginal) => {
  const real = await importOriginal<typeof import("./gateway-route")>();
  return {
    ...real,
    withGatewayHistory: async (request: Request, _path: string, handler: (c: unknown) => Promise<Response>) =>
      handler({ ports: ctx.ports, organizationId: ORG, channelId: CANAL, body: await request.json() }),
  };
});

import { POST } from "@/app/api/gateway/lid-identities/route";

function cuerpo(over: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    organizationId: ORG,
    channelId: CANAL,
    provider: "baileys-gateway",
    mapeos: [{ telefono: PN_A, lid: LID_A }],
    ...over,
  };
}

function peticion(body: unknown): Request {
  return new Request("http://localhost/api/gateway/lid-identities", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function puertos(over: Record<string, unknown> = {}): HistoryPorts {
  return {
    baseDisponible: async () => true,
    registrarIdentidadesLid: vi.fn(async () => ({ ok: true as const, aplicados: 1 })),
    ...over,
  } as unknown as HistoryPorts;
}

describe("POST /api/gateway/lid-identities", () => {
  it("aplica los pares y responde cuántos llegaron a una conversación del canal", async () => {
    const registrar = vi.fn(async () => ({ ok: true as const, aplicados: 2 }));
    ctx.ports = puertos({ registrarIdentidadesLid: registrar });

    const res = await POST(peticion(cuerpo({ mapeos: [{ telefono: PN_A, lid: LID_A }, { telefono: PN_B, lid: LID_B }] })));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aplicados: 2 });
    expect(registrar).toHaveBeenCalledWith({
      organizationId: ORG,
      channelId: CANAL,
      mapeos: [{ telefono: PN_A, lid: LID_A }, { telefono: PN_B, lid: LID_B }],
    });
  });

  it("responde 0 cuando ningún par tiene conversación (no es un error)", async () => {
    const registrar = vi.fn(async () => ({ ok: true as const, aplicados: 0 }));
    ctx.ports = puertos({ registrarIdentidadesLid: registrar });

    const res = await POST(peticion(cuerpo()));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aplicados: 0 });
  });

  it("rechaza (400) un par cuyo LID no termina en @lid y no escribe", async () => {
    const registrar = vi.fn();
    ctx.ports = puertos({ registrarIdentidadesLid: registrar });

    const res = await POST(peticion(cuerpo({ mapeos: [{ telefono: PN_A, lid: PN_B }] })));

    expect(res.status).toBe(400);
    expect(registrar).not.toHaveBeenCalled();
  });

  it("rechaza (400) un par cuyo teléfono no es un JID de número y no escribe", async () => {
    const registrar = vi.fn();
    ctx.ports = puertos({ registrarIdentidadesLid: registrar });

    const res = await POST(peticion(cuerpo({ mapeos: [{ telefono: LID_A, lid: LID_B }] })));

    expect(res.status).toBe(400);
    expect(registrar).not.toHaveBeenCalled();
  });

  it("rechaza (400) una lista vacía: el gateway no la envía", async () => {
    const registrar = vi.fn();
    ctx.ports = puertos({ registrarIdentidadesLid: registrar });

    const res = await POST(peticion(cuerpo({ mapeos: [] })));

    expect(res.status).toBe(400);
    expect(registrar).not.toHaveBeenCalled();
  });

  it("rechaza (403) pares de otra organización y no escribe", async () => {
    const registrar = vi.fn();
    ctx.ports = puertos({ registrarIdentidadesLid: registrar });

    const res = await POST(peticion(cuerpo({ organizationId: OTRA_ORG })));

    expect(res.status).toBe(403);
    expect(registrar).not.toHaveBeenCalled();
  });

  it("responde 503 si la base no está disponible y no escribe", async () => {
    const registrar = vi.fn();
    ctx.ports = puertos({ baseDisponible: async () => false, registrarIdentidadesLid: registrar });

    const res = await POST(peticion(cuerpo()));

    expect(res.status).toBe(503);
    expect(registrar).not.toHaveBeenCalled();
  });
});
