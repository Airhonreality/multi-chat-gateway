import { expect, test } from "@playwright/test";
import { memoryAdapter } from "better-auth/adapters/memory";
import {
  AuthNotConfiguredError,
  betterAuthSession,
  createAuth,
  getLiveAuth,
  toAppSession,
} from "../../src/lib/auth/better-auth";

/* E12 · hallazgo B: Better Auth (versión exacta en apps/web/package.json). Se prueba con su
   adaptador de memoria: la instancia real, sin base externa. En live no hay adaptador de base
   todavía, así que la lectura de sesión debe fallar cerrada (sin sesión). */

const SECRET = "prueba-secreto-de-prueba-no-real-0000000000";
const BASE_URL = "http://localhost:3009";

function makeAuth() {
  return createAuth({
    secret: SECRET,
    baseURL: BASE_URL,
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
  });
}

test.describe("E12 · Better Auth", () => {
  test("sin cookie de sesión, getSession devuelve null", async () => {
    const auth = makeAuth();
    const result = await auth.api.getSession({ headers: new Headers() });
    expect(result).toBeNull();
  });

  test("con una cookie inventada, getSession devuelve null y no lanza", async () => {
    const auth = makeAuth();
    const headers = new Headers({ cookie: "better-auth.session_token=inventada.firma" });
    expect(await auth.api.getSession({ headers })).toBeNull();
  });

  test("el registro público está deshabilitado: nadie se crea una cuenta desde la API", async () => {
    const auth = makeAuth();
    await expect(
      auth.api.signUpEmail({ body: { email: "x@example.com", password: "contraseña-de-prueba-1", name: "X" } }),
    ).rejects.toThrow();
  });
});

test.describe("E12 · traducción de la sesión", () => {
  test("usuario con organización, membresía y rol válidos: sesión de aplicación", () => {
    const session = toAppSession({
      user: { id: "u1", organizationId: "org-1", membershipId: "m-1", role: "operador" },
    });
    expect(session).toEqual({
      userId: "u1",
      organizationId: "org-1",
      membershipId: "m-1",
      role: "operador",
      source: "better-auth",
    });
  });

  test("falta cualquier campo de autorización: sin sesión", () => {
    expect(toAppSession({ user: { id: "u1", membershipId: "m", role: "admin" } })).toBeNull();
    expect(toAppSession({ user: { id: "u1", organizationId: "o", role: "admin" } })).toBeNull();
    expect(toAppSession({ user: { id: "u1", organizationId: "o", membershipId: "m" } })).toBeNull();
  });

  test("roles de base de datos o desconocidos no se aceptan", () => {
    for (const role of ["owner", "agent", "viewer", "root", ""]) {
      expect(toAppSession({ user: { id: "u1", organizationId: "o", membershipId: "m", role } }), role).toBeNull();
    }
  });
});

test.describe("E12 · lectura de sesión live falla cerrada", () => {
  test("sin adaptador de base, getLiveAuth lanza AuthNotConfiguredError", () => {
    expect(() => getLiveAuth({ AUTH_SECRET: SECRET, APP_URL: BASE_URL })).toThrow(AuthNotConfiguredError);
  });

  test("betterAuthSession devuelve null (sin sesión) cuando no hay adaptador", async () => {
    expect(await betterAuthSession(new Headers({ cookie: "better-auth.session_token=x" }))).toBeNull();
  });

  test("sin AUTH_SECRET o APP_URL tampoco hay instancia", () => {
    const db = memoryAdapter({ user: [], session: [], account: [], verification: [] });
    expect(() => getLiveAuth({ APP_URL: BASE_URL }, db)).toThrow(AuthNotConfiguredError);
    expect(() => getLiveAuth({ AUTH_SECRET: SECRET }, db)).toThrow(AuthNotConfiguredError);
  });
});
