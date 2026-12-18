import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signGatewayRequest } from "@agency/channel-baileys-client/protocol";
import { createLiveContainer, openDatabase, organizations, parseMasterKey, type LiveContainer } from "@agency/db";
import { account, appSettings, memberships, user } from "@agency/db";

const runtime: { container: LiveContainer | null } = { container: null };

vi.mock("@/lib/runtime", () => ({
  getRuntime: async () => ({ container: runtime.container }),
  isLiveContainer: () => true,
}));
vi.mock("@/lib/log/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { POST } = await import("@/app/api/webhooks/baileys-gateway/route");
const { reregistrarGatewayDesarrollo } = await import("./gateway-reregistro");
const { asegurarOrganizacionDesarrollo } = await import("./dev-org");

const PATH = "/api/webhooks/baileys-gateway";
const GATEWAY_ID = randomUUID();
const SHARED_SECRET = randomBytes(32).toString("base64url");
const PASSWORD = "contraseña-de-prueba-larga";

function latidoFirmado(secret: string): Request {
  const body = JSON.stringify({ kind: "health", health: { type: "heartbeat", detail: { connected: true, version: "test" } } });
  const headers = signGatewayRequest({ secret, gatewayId: GATEWAY_ID, method: "POST", path: PATH, body, timestampMs: Date.now() });
  return new Request(`http://localhost${PATH}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
}

/** Entrada completa de la organización de desarrollo. El id es el que el gateway lleva en gateway.json. */
function entrada(organizationId: string, overrides: Partial<{ password: string | null; email: string; name: string }> = {}) {
  return {
    organizationId,
    name: overrides.name ?? "HG",
    timezone: "Europe/Madrid",
    owner: {
      email: overrides.email ?? "dev@example.test",
      name: "Propietario de prueba",
      password: overrides.password === undefined ? PASSWORD : overrides.password,
    },
  };
}

/** Recuento de todas las filas que el alta podría tocar. Una segunda ejecución no debe cambiar ninguno. */
async function fotografia(c: LiveContainer) {
  const db = c.client.db;
  return {
    organizaciones: (await db.select().from(organizations)).length,
    miembros: (await db.select().from(memberships)).length,
    usuarios: (await db.select().from(user)).length,
    cuentas: (await db.select().from(account)).length,
    ajustes: (await db.select().from(appSettings)).length,
  };
}

describe("organización de desarrollo (id fijo de la identidad del gateway)", () => {
  let container: LiveContainer;
  let orgId: string;

  beforeEach(async () => {
    orgId = randomUUID();
    const client = await openDatabase();
    container = await createLiveContainer({ pglite: client, masterKey: parseMasterKey(randomBytes(32).toString("base64")), realMode: true });
    runtime.container = container;
  }, 60_000);

  afterEach(async () => {
    runtime.container = null;
    await container.close();
  }, 60_000);

  it("crea la organización con el id fijo, su propietario y deja la instalación completada", async () => {
    const r = await asegurarOrganizacionDesarrollo(container, entrada(orgId));

    expect(r).toMatchObject({ ok: true, accion: "creada", organizationId: orgId, antes: { organizaciones: 0 }, despues: { organizaciones: 1, miembros: 1 } });
    const [org] = await container.client.db.select().from(organizations);
    expect(org).toMatchObject({ id: orgId, name: "HG", timezone: "Europe/Madrid" });
    const miembros = await container.client.db.select().from(memberships);
    expect(miembros).toHaveLength(1);
    expect(miembros[0]).toMatchObject({ organizationId: orgId, role: "owner", status: "active" });
    expect((await container.instance.getInstallation())?.status).toBe("completed");
    expect(await container.instance.getSetting("instance")).toMatchObject({ agencyName: "HG", timezone: "Europe/Madrid" });
  });

  it("una segunda ejecución no cambia nada y lo dice", async () => {
    await asegurarOrganizacionDesarrollo(container, entrada(orgId));
    const antes = await fotografia(container);

    const segunda = await asegurarOrganizacionDesarrollo(container, entrada(orgId));

    expect(segunda).toMatchObject({ ok: true, accion: "sin_cambios", organizationId: orgId });
    expect(await fotografia(container)).toEqual(antes);
  });

  it("sin contraseña, la cuenta queda sin hash y el resultado lo indica; el resultado nunca contiene la contraseña", async () => {
    const r = await asegurarOrganizacionDesarrollo(container, entrada(orgId, { password: null }));

    expect(r).toMatchObject({ ok: true, accion: "creada", propietarioSinContrasena: true });
    const [cuenta] = await container.client.db.select().from(account);
    expect(cuenta?.password).toBeNull();
    expect(JSON.stringify(r)).not.toContain(PASSWORD);
  });

  it("con contraseña, el hash se guarda y la contraseña en claro no aparece en el resultado", async () => {
    const r = await asegurarOrganizacionDesarrollo(container, entrada(orgId));

    expect(r).toMatchObject({ ok: true, propietarioSinContrasena: false });
    const [cuenta] = await container.client.db.select().from(account);
    expect(cuenta?.password).toBeTruthy();
    expect(cuenta?.password).not.toBe(PASSWORD);
    expect(JSON.stringify(r)).not.toContain(PASSWORD);
  });

  it("si la base ya tiene otra organización, no crea una segunda y no escribe nada", async () => {
    await asegurarOrganizacionDesarrollo(container, entrada(orgId));
    const antes = await fotografia(container);

    const otra = await asegurarOrganizacionDesarrollo(container, entrada(randomUUID(), { name: "Otra organización" }));

    expect(otra.ok).toBe(false);
    expect(await fotografia(container)).toEqual(antes);
  });

  it("reutiliza una organización existente por nombre exacto aunque su id sea otro: no crea ni cambia nada y marca que no coincide con la identidad", async () => {
    await asegurarOrganizacionDesarrollo(container, entrada(orgId, { name: "HG" }));
    const antes = await fotografia(container);
    const otroId = randomUUID();

    const r = await asegurarOrganizacionDesarrollo(container, entrada(otroId, { name: "HG" }));

    expect(r).toMatchObject({ ok: true, accion: "sin_cambios", organizationId: orgId, nombre: "HG", coincideConIdentidad: false });
    expect(await fotografia(container)).toEqual(antes);
    const orgs = await container.client.db.select().from(organizations);
    expect(orgs.map((o) => o.id)).toEqual([orgId]);
  });

  it("por id reutiliza la organización sin renombrarla aunque el nombre pedido sea otro", async () => {
    await asegurarOrganizacionDesarrollo(container, entrada(orgId, { name: "HG" }));

    const r = await asegurarOrganizacionDesarrollo(container, entrada(orgId, { name: "Agencia (local)" }));

    expect(r).toMatchObject({ ok: true, accion: "sin_cambios", organizationId: orgId, nombre: "HG", coincideConIdentidad: true });
    const [org] = await container.client.db.select().from(organizations);
    expect(org?.name).toBe("HG");
  });

  it("sin datos de propietario y sin organización, no escribe nada", async () => {
    const r = await asegurarOrganizacionDesarrollo(container, { organizationId: orgId, name: "Agencia (local)", timezone: "UTC" });

    expect(r.ok).toBe(false);
    expect(await fotografia(container)).toEqual({ organizaciones: 0, miembros: 0, usuarios: 0, cuentas: 0, ajustes: 0 });
  });

  it("rechaza un id que no es UUID sin escribir nada", async () => {
    const r = await asegurarOrganizacionDesarrollo(container, entrada("no-es-un-uuid"));

    expect(r.ok).toBe(false);
    expect((await fotografia(container)).organizaciones).toBe(0);
  });

  it("si una ejecución anterior dejó la instalación en owner_created, la completa sin duplicar nada", async () => {
    await container.instance.ensureInstallation(1);
    await container.instance.createOwner({
      organizationId: orgId,
      organizationName: "Agencia (local)",
      timezone: "UTC",
      email: "dev@example.test",
      name: "Propietario de prueba",
      passwordHash: null,
    });
    expect((await container.instance.getInstallation())?.status).toBe("owner_created");

    const r = await asegurarOrganizacionDesarrollo(container, entrada(orgId));

    expect(r).toMatchObject({ ok: true, accion: "completada" });
    expect((await container.instance.getInstallation())?.status).toBe("completed");
    expect(await fotografia(container)).toMatchObject({ organizaciones: 1, miembros: 1, usuarios: 1 });
  });

  it("la organización creada sirve al registro del gateway: el re-registro pasa y el webhook firmado responde 200", async () => {
    const creada = await asegurarOrganizacionDesarrollo(container, entrada(orgId));
    expect(creada.ok).toBe(true);

    const antes = await POST(latidoFirmado(SHARED_SECRET));
    expect(antes.status).toBe(401);

    const r = await reregistrarGatewayDesarrollo(
      { gateways: container.gateways, secretsAdmin: container.secretsAdmin! },
      { organizationId: orgId, membershipId: null, gatewayId: GATEWAY_ID, sharedSecret: SHARED_SECRET, displayName: "Gateway WhatsApp" },
    );
    expect(r).toMatchObject({ ok: true, creado: true });

    const despues = await POST(latidoFirmado(SHARED_SECRET));
    expect(despues.status).toBe(200);
  });
});
