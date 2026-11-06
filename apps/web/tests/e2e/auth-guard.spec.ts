import { expect, test } from "@playwright/test";
import { E2E_SERVERS } from "./helpers";
import { decideAccess } from "../../src/lib/auth/guard";
import { PERMISSIONS, can, parseRole } from "../../src/lib/auth/policy";
import {
  mockSession,
  mockSessionEnabled,
  resolveSession,
  type Session,
} from "../../src/lib/auth/session";

/* E12 · hallazgo B: autenticación y RBAC por ruta.
   - Pruebas de decisión (funciones puras): matriz de roles y permisos, y puerta del puerto de sesión.
   - Pruebas HTTP: servidor base (admin en mock), servidor operador (MOCK_SESSION_ROLE=operador) y
     servidor live con variables ficticias (sin adaptador de sesión: todo responde 401). */

const LIVE = E2E_SERVERS.live;
const OPERADOR = E2E_SERVERS.operador;
const BASE = E2E_SERVERS.base;
const UUID = "e0000000-0000-4000-8000-000000000001";

const SESSION_ADMIN: Session = {
  userId: "u-admin",
  organizationId: "org-a",
  membershipId: "m-admin",
  role: "admin",
  source: "better-auth",
};
const SESSION_OPERADOR: Session = { ...SESSION_ADMIN, userId: "u-op", membershipId: "m-op", role: "operador" };

test.describe("E12 · matriz de permisos", () => {
  test("admin tiene todos los permisos; operador no administra la instancia", () => {
    for (const p of PERMISSIONS) expect(can("admin", p), p).toBe(true);
    expect(can("operador", "inbox:read")).toBe(true);
    expect(can("operador", "inbox:operate")).toBe(true);
    expect(can("operador", "admin:manage")).toBe(false);
  });

  test("sin sesión: 401 para cualquier permiso", () => {
    for (const p of PERMISSIONS) {
      const d = decideAccess(null, p);
      expect(d.allowed, p).toBe(false);
      expect(d.allowed === false && d.status).toBe(401);
    }
  });

  test("operador sobre acción de admin: 403; admin: 200", () => {
    const denied = decideAccess(SESSION_OPERADOR, "admin:manage");
    expect(denied).toMatchObject({ allowed: false, status: 403, code: "FORBIDDEN" });
    expect(decideAccess(SESSION_ADMIN, "admin:manage")).toEqual({ allowed: true, status: 200 });
  });

  test("rol desconocido o membresía viewer no son roles de aplicación", () => {
    expect(parseRole("owner")).toBeNull();
    expect(parseRole("viewer")).toBeNull();
    expect(parseRole("root")).toBeNull();
    expect(parseRole("admin")).toBe("admin");
  });
});

test.describe("E12 · puerto de sesión de mock", () => {
  const cases: Array<[string, { DATA_MODE?: string; NODE_ENV?: string }, boolean]> = [
    ["mock en development", { DATA_MODE: "mock", NODE_ENV: "development" }, true],
    ["mock en test", { DATA_MODE: "mock", NODE_ENV: "test" }, true],
    ["mock en production", { DATA_MODE: "mock", NODE_ENV: "production" }, false],
    ["live en development", { DATA_MODE: "live", NODE_ENV: "development" }, false],
    ["DATA_MODE ausente", { NODE_ENV: "development" }, false],
  ];
  for (const [name, env, expected] of cases) {
    test(`${name} -> ${expected ? "usuario fijo" : "sin usuario fijo"}`, () => {
      expect(mockSessionEnabled(env)).toBe(expected);
    });
  }

  test("por defecto es admin; un rol mal escrito no concede sesión", () => {
    expect(mockSession({ DATA_MODE: "mock", NODE_ENV: "development" })?.role).toBe("admin");
    expect(mockSession({ DATA_MODE: "mock", NODE_ENV: "development", MOCK_SESSION_ROLE: "operador" })?.role).toBe(
      "operador",
    );
    expect(mockSession({ DATA_MODE: "mock", NODE_ENV: "development", MOCK_SESSION_ROLE: "root" })).toBeNull();
  });

  test("en live no se usa el usuario fijo y no se llama a la lectura de sesión de mock", async () => {
    const headers = new Headers({ cookie: "better-auth.session_token=falso" });
    const session = await resolveSession({ DATA_MODE: "live", NODE_ENV: "development" }, headers, async () => null);
    expect(session).toBeNull();
    const fromMock = await resolveSession({ DATA_MODE: "mock", NODE_ENV: "development" }, headers, async () => {
      throw new Error("no debe llamarse en mock");
    });
    expect(fromMock?.source).toBe("mock-session-port");
  });
});

test.describe("E12 · HTTP sin sesión en live responde 401", () => {
  const cases: Array<{ method: "GET" | "POST"; path: string; data?: unknown }> = [
    { method: "GET", path: "/api/inbox" },
    { method: "GET", path: "/api/crm/search?q=ana" },
    { method: "GET", path: `/api/crm/contacts/${UUID}` },
    { method: "POST", path: `/api/crm/contacts/${UUID}/stage`, data: { toStageId: UUID } },
    { method: "POST", path: `/api/inbox/conversations/${UUID}/assign`, data: { assigned: true } },
    { method: "POST", path: `/api/inbox/conversations/${UUID}/automode`, data: { automode: "HUMAN" } },
    { method: "POST", path: `/api/inbox/conversations/${UUID}/messages`, data: { text: "hola" } },
    { method: "POST", path: `/api/inbox/drafts/${UUID}/decision`, data: { decision: "reject" } },
    { method: "POST", path: `/api/inbox/messages/${UUID}/retry` },
    { method: "POST", path: "/api/realtime/token" },
    { method: "GET", path: `/api/realtime/stream?channel=conv:${UUID}` },
    { method: "POST", path: "/api/realtime/simulate-inbound", data: { conversationId: UUID, text: "x" } },
  ];

  for (const c of cases) {
    test(`${c.method} ${c.path.split("?")[0]} -> 401 sin cookie`, async ({ request }) => {
      const res = await request.fetch(`${LIVE}${c.path}`, {
        method: c.method,
        data: c.data,
      });
      expect(res.status()).toBe(401);
      expect((await res.json()).error.code).toBe("UNAUTHENTICATED");
    });
  }

  test("una cookie con aspecto de sesión tampoco basta: sigue 401", async ({ request }) => {
    const res = await request.get(`${LIVE}/api/inbox`, {
      headers: { cookie: "better-auth.session_token=cualquier-cosa" },
    });
    expect(res.status()).toBe(401);
  });

  test("/admin/health no muestra nada en live sin sesión", async ({ request }) => {
    const res = await request.get(`${LIVE}/admin/health`);
    expect(res.status()).toBe(404);
  });
});

test.describe("E12 · HTTP con rol operador", () => {
  test("acción de admin (simulate-inbound) -> 403", async ({ request }) => {
    const res = await request.post(`${OPERADOR}/api/realtime/simulate-inbound`, {
      data: { conversationId: UUID, text: "x" },
    });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe("FORBIDDEN");
  });

  test("/admin/health -> 404 (no revela la pantalla de admin)", async ({ request }) => {
    expect((await request.get(`${OPERADOR}/admin/health`)).status()).toBe(404);
  });

  test("operación de bandeja permitida: GET /api/inbox -> 200", async ({ request }) => {
    expect((await request.get(`${OPERADOR}/api/inbox`)).status()).toBe(200);
  });

  test("el admin de la instancia base lee la bandeja (200)", async ({ request }) => {
    const res = await request.get(`${BASE}/api/inbox`);
    expect(res.status()).toBe(200);
  });
});
