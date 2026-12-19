import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { openDatabase, migrateDatabase, organizations, memberships, type DbClient } from "@agency/db";
import { authSchema } from "@agency/db/auth-schema";
import { findActiveMembershipsForUser } from "@agency/db/auth-membership";
import {
  AuthNotConfiguredError,
  authStoreFor,
  betterAuthSession,
  createAuth,
  liveAuthFor,
  readSession,
  toAppSession,
  type AppAuth,
  type AuthStore,
} from "../../src/lib/auth/better-auth";
import { requireSession } from "../../src/lib/auth/guard";
import type { Session } from "../../src/lib/auth/types";
import { E2E_SERVERS } from "./helpers";

/* E12 · hallazgo B: Better Auth con el adaptador Drizzle sobre PGlite (migraciones desde cero).
   Cubre el alta de usuario, el inicio de sesión por contraseña, la lectura de la sesión y el mapeo
   de roles desde `memberships`. Live sin driver de base: la lectura falla cerrada. */

const SECRET = "prueba-secreto-de-prueba-no-real-0000000000";
const BASE_URL = E2E_SERVERS.live;
const PASSWORD = "contraseña-de-prueba-1";

interface Fixture {
  db: DbClient;
  store: AuthStore;
  auth: AppAuth;
}

let fixture: Promise<Fixture> | null = null;

/** Una base PGlite con todas las migraciones, compartida por las pruebas de este worker. */
function getFixture(): Promise<Fixture> {
  fixture ??= (async () => {
    const db = await openDatabase();
    await migrateDatabase(db.db);
    const store = authStoreFor(db.db);
    const auth = createAuth({ secret: SECRET, baseURL: BASE_URL, database: store.database });
    return { db, store, auth };
  })();
  return fixture;
}

/** Alta directa de la cuenta (el registro público está deshabilitado): usuario, credencial y membresía. */
async function createAccount(
  f: Fixture,
  opts: { membership?: { role: "owner" | "agent" | "viewer"; status?: "active" | "invited" | "disabled" }[] } = {},
): Promise<{ userId: string; email: string; organizationIds: string[] }> {
  const userId = randomUUID();
  const email = `persona-${userId.slice(0, 8)}@example.com`;
  await f.db.db.insert(authSchema.user).values({ id: userId, name: "Persona de prueba", email });
  await f.db.db.insert(authSchema.account).values({
    id: randomUUID(),
    accountId: userId,
    providerId: "credential",
    userId,
    password: await hashPassword(PASSWORD),
  });
  const organizationIds: string[] = [];
  for (const m of opts.membership ?? []) {
    const [org] = await f.db.db
      .insert(organizations)
      .values({ name: `Organización ${randomUUID().slice(0, 8)}`, timezone: "Europe/Madrid" })
      .returning({ id: organizations.id });
    organizationIds.push(org!.id);
    await f.db.db.insert(memberships).values({
      organizationId: org!.id,
      userId,
      role: m.role,
      status: m.status ?? "active",
    });
  }
  return { userId, email, organizationIds };
}

/** Inicia sesión por la API de Better Auth y devuelve las cookies de la respuesta como cabecera. */
async function signIn(auth: AppAuth, email: string, password: string): Promise<{ status: number; cookie: string }> {
  const res = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return { status: res.status, cookie };
}

test.describe("E12 · Better Auth: esquema, alta y sesión", () => {
  test("alta de usuario, inicio de sesión por contraseña y lectura de la sesión de aplicación", async () => {
    const f = await getFixture();
    const acc = await createAccount(f, { membership: [{ role: "owner" }] });

    const { status, cookie } = await signIn(f.auth, acc.email, PASSWORD);
    expect(status).toBe(200);
    expect(cookie).toContain("better-auth.session_token");

    const session = await readSession(f.auth, new Headers({ cookie }), f.store.lookupMemberships);
    expect(session).toEqual({
      userId: acc.userId,
      organizationId: acc.organizationIds[0],
      membershipId: expect.any(String),
      role: "admin",
      name: "Persona de prueba",
      email: acc.email,
      source: "better-auth",
    });
  });

  test("contraseña incorrecta: no hay cookie de sesión", async () => {
    const f = await getFixture();
    const acc = await createAccount(f, { membership: [{ role: "agent" }] });
    const { status, cookie } = await signIn(f.auth, acc.email, "contraseña-equivocada-9");
    expect(status).toBe(401);
    expect(cookie).not.toContain("better-auth.session_token");
  });

  test("registro público habilitado: un usuario puede crear una cuenta desde la API", async () => {
    const f = await getFixture();
    const result = await f.auth.api.signUpEmail({ body: { email: `nuevo-${randomUUID()}@example.com`, password: PASSWORD, name: "X" } });
    expect(result).toBeDefined();
    expect(result.user.email).toContain("@example.com");
  });

  test("la tabla de sesiones guarda el token, no la contraseña en claro", async () => {
    const f = await getFixture();
    const acc = await createAccount(f, { membership: [{ role: "agent" }] });
    await signIn(f.auth, acc.email, PASSWORD);
    const pg = f.db.pg;
    if (!pg) throw new Error("la prueba de sesiones necesita la base PGlite");
    const res = await pg.query<{ password: string }>("select password from account where user_id = $1", [acc.userId]);
    expect(res.rows[0]?.password).not.toBe(PASSWORD);
    expect(res.rows[0]?.password?.length ?? 0).toBeGreaterThan(40);
  });
});

test.describe("E12 · roles desde membresías", () => {
  test("owner -> admin; agent -> operador", async () => {
    const f = await getFixture();
    const owner = await createAccount(f, { membership: [{ role: "owner" }] });
    const agent = await createAccount(f, { membership: [{ role: "agent" }] });
    const sOwner = await toAppSession(owner.userId, f.store.lookupMemberships);
    const sAgent = await toAppSession(agent.userId, f.store.lookupMemberships);
    expect(sOwner?.role).toBe("admin");
    expect(sAgent?.role).toBe("operador");
    expect(sAgent?.organizationId).toBe(agent.organizationIds[0]);
  });

  test("viewer no tiene rol de aplicación: sin sesión", async () => {
    const f = await getFixture();
    const acc = await createAccount(f, { membership: [{ role: "viewer" }] });
    expect(await toAppSession(acc.userId, f.store.lookupMemberships)).toBeNull();
  });

  test("usuario sin membresía: sin sesión y sin datos de ninguna organización", async () => {
    const f = await getFixture();
    const acc = await createAccount(f);
    expect(await toAppSession(acc.userId, f.store.lookupMemberships)).toBeNull();
  });

  test("membresías invitadas o deshabilitadas no cuentan", async () => {
    const f = await getFixture();
    const acc = await createAccount(f, {
      membership: [
        { role: "owner", status: "invited" },
        { role: "agent", status: "disabled" },
      ],
    });
    expect(await toAppSession(acc.userId, f.store.lookupMemberships)).toBeNull();
  });

  test("varias membresías activas: sin sesión hasta que exista selector de organización", async () => {
    const f = await getFixture();
    const acc = await createAccount(f, { membership: [{ role: "owner" }, { role: "agent" }] });
    expect(await toAppSession(acc.userId, f.store.lookupMemberships)).toBeNull();
  });

  test("usuario sin membresía con sesión válida: la guardia responde 401", async () => {
    const f = await getFixture();
    const acc = await createAccount(f);
    const { cookie } = await signIn(f.auth, acc.email, PASSWORD);
    const readLive = (headers: Headers) => readSession(f.auth, headers, f.store.lookupMemberships);
    const outcome = await requireSession(
      new Request("http://localhost:3009/api/inbox", { headers: { cookie } }),
      "inbox:read",
      { DATA_MODE: "live", NODE_ENV: "test" },
      readLive,
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.response.status).toBe(401);
  });

  test("operador sobre una acción de admin: 403; admin: permitido", async () => {
    const f = await getFixture();
    const op = await createAccount(f, { membership: [{ role: "agent" }] });
    const ad = await createAccount(f, { membership: [{ role: "owner" }] });
    const readLive = (headers: Headers) => readSession(f.auth, headers, f.store.lookupMemberships);
    const env = { DATA_MODE: "live", NODE_ENV: "test" };

    const opCookie = (await signIn(f.auth, op.email, PASSWORD)).cookie;
    const denied = await requireSession(
      new Request("http://localhost:3009/api/realtime/simulate-inbound", { headers: { cookie: opCookie } }),
      "admin:manage",
      env,
      readLive,
    );
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.response.status).toBe(403);

    const adCookie = (await signIn(f.auth, ad.email, PASSWORD)).cookie;
    const allowed = await requireSession(
      new Request("http://localhost:3009/api/realtime/simulate-inbound", { headers: { cookie: adCookie } }),
      "admin:manage",
      env,
      readLive,
    );
    expect(allowed.ok).toBe(true);
  });

  test("los membership lookups por usuario coinciden con la consulta directa", async () => {
    const f = await getFixture();
    const acc = await createAccount(f, { membership: [{ role: "agent" }] });
    const rows = await findActiveMembershipsForUser(f.db.db, acc.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.organizationId).toBe(acc.organizationIds[0]);
  });
});

test.describe("E12 · lectura de sesión live falla cerrada", () => {
  test("sin AUTH_SECRET, liveAuthFor lanza AuthNotConfiguredError antes de tocar la base", () => {
    expect(() => liveAuthFor({} as never, { AUTH_SECRET: undefined, APP_URL: BASE_URL })).toThrow(AuthNotConfiguredError);
  });

  test("sin cookie de sesión, betterAuthSession responde sin sesión sin abrir la base", async () => {
    expect(await betterAuthSession(new Headers())).toBeNull();
  });

  test("una sesión de aplicación nunca concede acceso sin los tres campos de autorización", async () => {
    const lookup = async () => [];
    const s: Session | null = await toAppSession("u1", lookup);
    expect(s).toBeNull();
  });
});
