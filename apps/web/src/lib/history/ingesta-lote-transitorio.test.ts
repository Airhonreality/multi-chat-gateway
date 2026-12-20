import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import type { HistoryPorts } from "./ports";

// La ruta corre con el envoltorio real (withGatewayHistory): el 503 del lote lo da su catch. Solo se simulan la
// autenticación HMAC y el contenedor vivo, que tienen sus propias pruebas.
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

function evento(providerMessageId: string = `MSG-${randomUUID()}`): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CANAL,
    provider: "baileys-gateway",
    providerMessageId,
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

interface PuertosFalsos {
  /** Resultado de la ingesta de cada evento. Por defecto, ingerido sin incidencias. */
  ingesta?: (event: HistoryEventV2) => Promise<unknown>;
  /** Respuesta de la comprobación de la base, llamada a llamada. Por defecto, abierta. */
  base?: () => Promise<boolean>;
}

/** Puertos de prueba: la ingesta y la base se controlan desde cada prueba; el cierre del lote no hace nada. */
function puertosFalsos({ ingesta, base }: PuertosFalsos = {}): HistoryPorts {
  return {
    ingestHistoryEvent: async ({ event }: { event: HistoryEventV2 }) =>
      ingesta ? ingesta(event) : { ok: true, duplicate: false, conversationId: randomUUID() },
    cerrarLoteHistorial: async () => undefined,
    baseDisponible: base ?? (async () => true),
  } as unknown as HistoryPorts;
}

/** Puertos cuya ingesta lanza `error` para cualquier evento. */
function puertosQueFallan(error: unknown): HistoryPorts {
  return puertosFalsos({
    ingesta: async () => {
      throw error;
    },
  });
}

function autenticadoCon(ports: HistoryPorts): void {
  simulado.auth = { container: { history: ports }, gatewayId: "gw-prueba", organizationId: ORG, channelId: CANAL };
}

async function postLote(eventos: HistoryEventV2[]): Promise<Response> {
  const { POST } = await import("@/app/api/gateway/events/route");
  return POST(new Request("http://localhost/api/gateway/events", { method: "POST", body: JSON.stringify({ events: eventos }) }));
}

describe("ruta de lotes con el envoltorio real: transitorio (503 del lote) frente a determinista (INTERNAL) (D102)", () => {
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

  it("un código reintentable de PostgreSQL solo en la causa (40001) también responde 503", async () => {
    const causa = Object.assign(new Error("could not serialize access due to concurrent update"), { code: "40001" });
    autenticadoCon(puertosQueFallan(Object.assign(new Error("Failed query"), { cause: causa })));

    const res = await postLote([evento()]);

    expect(res.status).toBe(503);
  });

  it("con la base cerrada, el lote responde 503 antes de ingerir nada", async () => {
    const ingesta = vi.fn(async () => ({ ok: true, duplicate: false, conversationId: randomUUID() }));
    autenticadoCon(puertosFalsos({ base: async () => false, ingesta }));

    const res = await postLote([evento()]);

    expect(res.status).toBe(503);
    expect(ingesta).not.toHaveBeenCalled();
  });

  it("si la base se cierra a mitad de lote, un error sin código cuenta como transitorio: 503 para el lote", async () => {
    // La comprobación previa a la ingesta ve la base abierta; la que sigue al error, ya cerrada (apagado).
    let comprobaciones = 0;
    const base = async () => {
      comprobaciones += 1;
      return comprobaciones === 1;
    };
    autenticadoCon(
      puertosFalsos({
        base,
        ingesta: async () => {
          throw new TypeError("Failed query: insert");
        },
      }),
    );

    const res = await postLote([evento("A-1"), evento("A-2")]);

    expect(res.status).toBe(503);
  });

  it("un error sin código con la base abierta es determinista: el lote responde 200 y ese evento sale INTERNAL", async () => {
    autenticadoCon(
      puertosFalsos({
        ingesta: async (event) => {
          if (event.providerMessageId === "X-MID") throw new TypeError("mensaje que siempre falla");
          return { ok: true, duplicate: false, conversationId: randomUUID() };
        },
      }),
    );

    const res = await postLote([evento("A-1"), evento("X-MID")]);

    expect(res.status).toBe(200);
    const cuerpo = (await res.json()) as { results: unknown[] };
    expect(cuerpo.results).toEqual([
      expect.objectContaining({ providerMessageId: "A-1", ok: true }),
      { providerMessageId: "X-MID", ok: false, code: "INTERNAL" },
    ]);
  });
});
