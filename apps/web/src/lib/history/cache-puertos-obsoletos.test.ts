import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import { setLogSink } from "@/lib/log/logger";
import type { HistoryPorts } from "./ports";

// Reproduce el 503 de /api/gateway/events tras un cambio de código con el proceso vivo: el contenedor
// cacheado en globalThis (runtime.ts) conserva el objeto `history` del cableado anterior, sin los métodos
// nuevos. Aquí se usa el getRuntime REAL (con la caché preparada) y el envoltorio real de la ruta. Solo se
// simulan la autenticación HMAC (que pasa el contenedor que recibe) y la fábrica de puertos vigente.
const simulado = vi.hoisted(() => ({ crear: (): unknown => ({}) }));

vi.mock("@/lib/history/wiring", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/history/wiring")>();
  return {
    ...real,
    createHistoryPorts: () => simulado.crear(),
  };
});

vi.mock("@/lib/gateway-auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/gateway-auth")>();
  return {
    ...real,
    authenticateGateway: async (container: object) => ({
      container,
      gatewayId: "gw-prueba",
      organizationId: ORG,
      channelId: CANAL,
    }),
  };
});

const SLOT = Symbol.for("agency.app-runtime");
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

/** Puertos de la forma ANTIGUA: sin `cerrarLoteHistorial` ni `baseDisponible`. */
function puertosAntiguos() {
  const ingestHistoryEvent = vi.fn(async () => ({ ok: true, duplicate: false, conversationId: randomUUID() }));
  return { ingestHistoryEvent } as unknown as HistoryPorts;
}

/** Puertos de la forma ACTUAL, que devuelve la fábrica vigente. */
function puertosVigentes() {
  const ingestHistoryEvent = vi.fn(async () => ({ ok: true, duplicate: false, conversationId: randomUUID() }));
  return {
    ingestHistoryEvent,
    cerrarLoteHistorial: vi.fn(async () => undefined),
    baseDisponible: vi.fn(async () => true),
  } as unknown as HistoryPorts;
}

async function postLote(): Promise<Response> {
  const { POST } = await import("@/app/api/gateway/events/route");
  return POST(
    new Request("http://localhost/api/gateway/events", {
      method: "POST",
      body: JSON.stringify({ events: [evento()] }),
    }),
  );
}

describe("caché del contenedor con un cableado de historial anterior", () => {
  const holder = globalThis as unknown as Record<symbol, unknown>;
  let lineas: string[];

  beforeEach(() => {
    lineas = [];
    setLogSink((_nivel, linea) => lineas.push(linea));
  });

  afterEach(() => {
    delete holder[SLOT];
    setLogSink();
    vi.restoreAllMocks();
  });

  it("un contenedor cacheado con puertos de la forma antigua no responde 503: se recablea con la fábrica vigente", async () => {
    const antiguos = puertosAntiguos();
    const vigentes = puertosVigentes();
    simulado.crear = () => vigentes;
    // Contenedor que sigue vivo desde un arranque anterior: su `history` no tiene los métodos nuevos.
    const contenedor = { gateways: {}, gatewayCommands: {}, history: antiguos };
    holder[SLOT] = Promise.resolve({ mode: "live", container: contenedor });

    const res = await postLote();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ results: [{ ok: true }] });
    expect(vigentes.ingestHistoryEvent).toHaveBeenCalledTimes(1);
    expect((antiguos as unknown as { ingestHistoryEvent: { mock: { calls: unknown[] } } }).ingestHistoryEvent.mock.calls).toHaveLength(0);
  });

  it("con el cableado vigente ya puesto, la caché no vuelve a cablear en cada petición", async () => {
    const vigentes = puertosVigentes();
    const fabrica = vi.fn(() => vigentes);
    simulado.crear = fabrica;
    holder[SLOT] = Promise.resolve({ mode: "live", container: { gateways: {}, gatewayCommands: {} } });

    expect((await postLote()).status).toBe(200);
    expect((await postLote()).status).toBe(200);
    expect(fabrica).toHaveBeenCalledTimes(1);
  });

  it("el 503 registra el mensaje del error, además del nombre, sin volcar la pila", async () => {
    const fallo = puertosVigentes();
    (fallo as unknown as { baseDisponible: () => Promise<boolean> }).baseDisponible = async () => {
      throw new TypeError("base de prueba no lista");
    };
    simulado.crear = () => fallo;
    holder[SLOT] = Promise.resolve({ mode: "live", container: { gateways: {}, gatewayCommands: {}, history: puertosAntiguos() } });

    const res = await postLote();

    expect(res.status).toBe(503);
    const linea = lineas.find((l) => l.includes("history.gateway.failed"));
    expect(linea).toBeDefined();
    const registro = JSON.parse(linea!) as Record<string, unknown>;
    expect(registro.error).toBe("TypeError");
    expect(registro.message).toBe("base de prueba no lista");
    expect(linea).not.toContain("at ");
  });
});
