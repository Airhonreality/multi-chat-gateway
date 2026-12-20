import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import type { HistoryPorts } from "./ports";

// La ruta corre con el envoltorio real (withGatewayHistory), para probar que un fallo transitorio responde 503 para el
// lote: el 503 lo da su catch. Solo se simulan la autenticación HMAC y el contenedor vivo, que tienen sus propias pruebas.
const simulado = vi.hoisted(() => ({ auth: null as unknown }));

vi.mock("@/lib/runtime", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/runtime")>();
  return {
    ...real,
    // isLiveContainer exige las claves `gateways` y `gatewayCommands`.
    getRuntime: async () =>
      ({ container: { gateways: {}, gatewayCommands: {} } }) as unknown as Awaited<ReturnType<typeof real.getRuntime>>,
  };
});

vi.mock("@/lib/gateway-auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/gateway-auth")>();
  return {
    ...real,
    authenticateGateway: async () => simulado.auth as Awaited<ReturnType<typeof real.authenticateGateway>>,
  };
});

const ORG = randomUUID();
const CANAL = randomUUID();

function evento(): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CANAL,
    provider: "baileys-gateway",
    providerMessageId: `MSG-${randomUUID()}`,
    chatJid: "573000000000@s.whatsapp.net",
    chatKind: "individual",
    chatDisplayName: null,
    direction: "inbound",
    senderJid: "573000000000@s.whatsapp.net",
    senderDisplayName: null,
    occurredAt: "2026-12-18T10:00:00.000Z",
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: "hola" },
    origin: "history",
  };
}

/** Puertos cuya ingesta lanza `error`. El cierre del lote no hace nada. */
function puertosQueFallan(error: unknown): HistoryPorts {
  return {
    ingestHistoryEvent: async () => {
      throw error;
    },
    cerrarLoteHistorial: async () => undefined,
  } as unknown as HistoryPorts;
}

function autenticadoCon(ports: HistoryPorts): void {
  simulado.auth = { container: { history: ports }, gatewayId: "gw-prueba", organizationId: ORG, channelId: CANAL };
}

async function postLote(eventos: HistoryEventV2[]): Promise<Response> {
  const { POST } = await import("@/app/api/gateway/events/route");
  return POST(new Request("http://localhost/api/gateway/events", { method: "POST", body: JSON.stringify({ events: eventos }) }));
}

describe("ruta de lotes con el envoltorio real: un fallo transitorio tumba el lote con 503 (D102)", () => {
  it("un error de conectividad en la ingesta responde 503 para todo el lote", async () => {
    autenticadoCon(puertosQueFallan(Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" })));

    const res = await postLote([evento(), evento()]);

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: "HISTORY_UNAVAILABLE" } });
  });

  it("una base caída, con el código de PostgreSQL en la causa del error del ORM, también responde 503", async () => {
    const causa = Object.assign(new Error("terminating connection due to administrator command"), { code: "57P01" });
    autenticadoCon(puertosQueFallan(Object.assign(new Error("Failed query"), { cause: causa })));

    const res = await postLote([evento()]);

    expect(res.status).toBe(503);
  });
});
