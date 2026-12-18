import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signGatewayRequest } from "@agency/channel-baileys-client/protocol";
import { createLiveContainer, openDatabase, organizations, parseMasterKey, type LiveContainer } from "@agency/db";

const runtime: { container: LiveContainer | null } = { container: null };

vi.mock("@/lib/runtime", () => ({
  getRuntime: async () => ({ container: runtime.container }),
  isLiveContainer: () => true,
}));
vi.mock("@/lib/log/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { POST } = await import("@/app/api/webhooks/baileys-gateway/route");
const { reregistrarGatewayDesarrollo } = await import("./gateway-reregistro");

const PATH = "/api/webhooks/baileys-gateway";

/* Identidad de prueba: mismo formato que gateway.json (gatewayId, organizationId, sharedSecret). */
const GATEWAY_ID = randomUUID();
const ORG_ID = randomUUID();
const SHARED_SECRET = randomBytes(32).toString("base64url");

/** Petición de latido firmada con el secreto del gateway, como la envía apps/gateway-baileys. */
function latidoFirmado(secret: string): Request {
  const body = JSON.stringify({ kind: "health", health: { type: "heartbeat", detail: { connected: true, version: "test" } } });
  const headers = signGatewayRequest({ secret, gatewayId: GATEWAY_ID, method: "POST", path: PATH, body, timestampMs: Date.now() });
  return new Request(`http://localhost${PATH}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
}

describe("re-registro del gateway en la base viva (identidad existente, sin QR)", () => {
  let container: LiveContainer;

  beforeEach(async () => {
    const client = await openDatabase();
    container = await createLiveContainer({ pglite: client, masterKey: parseMasterKey(randomBytes(32).toString("base64")), realMode: true });
    await client.db.insert(organizations).values({ id: ORG_ID, name: "Organización de prueba" });
    runtime.container = container;
  }, 60_000);

  afterEach(async () => {
    runtime.container = null;
    await container.close();
  }, 60_000);

  it("antes del re-registro el webhook responde 401 a un gateway con su identidad (fila gateways ausente)", async () => {
    const res = await POST(latidoFirmado(SHARED_SECRET));
    expect(res.status).toBe(401);
  });

  it("tras el re-registro con la misma identidad el webhook responde 200", async () => {
    const antes = await POST(latidoFirmado(SHARED_SECRET));
    expect(antes.status).toBe(401);

    const r = await reregistrarGatewayDesarrollo(
      { gateways: container.gateways, secretsAdmin: container.secretsAdmin! },
      { organizationId: ORG_ID, membershipId: null, gatewayId: GATEWAY_ID, sharedSecret: SHARED_SECRET, displayName: "Gateway WhatsApp" },
    );
    expect(r).toMatchObject({ ok: true, creado: true });

    const despues = await POST(latidoFirmado(SHARED_SECRET));
    expect(despues.status).toBe(200);
  });

  it("un secreto distinto del guardado sigue dando 401 (la firma se verifica de verdad)", async () => {
    await reregistrarGatewayDesarrollo(
      { gateways: container.gateways, secretsAdmin: container.secretsAdmin! },
      { organizationId: ORG_ID, membershipId: null, gatewayId: GATEWAY_ID, sharedSecret: SHARED_SECRET, displayName: "Gateway WhatsApp" },
    );
    const res = await POST(latidoFirmado(randomBytes(32).toString("base64url")));
    expect(res.status).toBe(401);
  });

  it("repetir el re-registro no duplica la fila ni el canal", async () => {
    const deps = { gateways: container.gateways, secretsAdmin: container.secretsAdmin! };
    const input = { organizationId: ORG_ID, membershipId: null, gatewayId: GATEWAY_ID, sharedSecret: SHARED_SECRET, displayName: "Gateway WhatsApp" };
    const primero = await reregistrarGatewayDesarrollo(deps, input);
    const segundo = await reregistrarGatewayDesarrollo(deps, input);
    expect(primero).toMatchObject({ ok: true, creado: true });
    expect(segundo).toMatchObject({ ok: true, creado: false });
    const filas = await container.gateways.findById(GATEWAY_ID);
    expect(filas?.organizationId).toBe(ORG_ID);
    expect(res200(await POST(latidoFirmado(SHARED_SECRET)))).toBe(true);
  });

  it("un gateway existente de otra organización se rechaza sin tocar la fila", async () => {
    const otraOrg = randomUUID();
    await container.gateways.createBaileysGateway({
      organizationId: ORG_ID,
      membershipId: null,
      gatewayId: GATEWAY_ID,
      displayName: "Previo",
      capabilities: { text: true },
      secretName: `gateway.${GATEWAY_ID}.shared_secret`,
    });
    const r = await reregistrarGatewayDesarrollo(
      { gateways: container.gateways, secretsAdmin: container.secretsAdmin! },
      { organizationId: otraOrg, membershipId: null, gatewayId: GATEWAY_ID, sharedSecret: SHARED_SECRET, displayName: "x" },
    );
    expect(r.ok).toBe(false);
  });
});

function res200(res: Response): boolean {
  return res.status === 200;
}
