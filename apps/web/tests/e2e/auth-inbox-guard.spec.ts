import { expect, test } from "@playwright/test";
import { E2E_SERVERS } from "./helpers";

/* E12 · hallazgo B: /inbox exige sesión. En live, sin sesión, redirige a /acceso. En mock, el usuario
   fijo entra (solo DATA_MODE=mock y NODE_ENV!=production). */

const LIVE = E2E_SERVERS.live;

test.describe("E12 · acceso con Better Auth por HTTP", () => {
  test("live sin adaptador de base: el inicio de sesión responde 503 y no toca la base", async ({ request }) => {
    const res = await request.post(`${LIVE}/api/auth/sign-in/email`, {
      data: { email: "x@example.com", password: "contraseña-de-prueba-1" },
    });
    expect(res.status()).toBe(503);
    expect((await res.json()).error.code).toBe("AUTH_NOT_CONFIGURED");
  });

  test("mock: las rutas de Better Auth no existen (404)", async ({ request }) => {
    const res = await request.post(`${E2E_SERVERS.base}/api/auth/sign-in/email`, {
      data: { email: "x@example.com", password: "contraseña-de-prueba-1" },
    });
    expect(res.status()).toBe(404);
  });

  test("live: la página de acceso se muestra sin sesión", async ({ request }) => {
    const res = await request.get(`${LIVE}/acceso?next=/inbox`);
    expect(res.status()).toBe(200);
  });
});

test.describe("E12 · guarda de /inbox", () => {
  test("live sin sesión: redirección a /acceso (sin cargar el contenedor)", async ({ request }) => {
    const res = await request.get(`${LIVE}/inbox`, { maxRedirects: 0 });
    expect([307, 308]).toContain(res.status());
    const location = res.headers()["location"] ?? "";
    expect(location).toContain("/acceso?next=/inbox");
  });

  test("live sin sesión: el navegador termina en la página de acceso", async ({ page }) => {
    await page.goto(`${LIVE}/inbox`);
    await expect(page).toHaveURL(/\/acceso\?next=/);
    await expect(page.getByRole("heading", { name: "Acceder" })).toBeVisible();
  });

  test("live con cookie inventada: sigue redirigiendo", async ({ request }) => {
    const res = await request.get(`${LIVE}/inbox`, {
      maxRedirects: 0,
      headers: { cookie: "better-auth.session_token=cualquier-cosa" },
    });
    expect([307, 308]).toContain(res.status());
  });

  test("mock (admin fijo): /inbox responde 200 sin redirigir", async ({ request }) => {
    const res = await request.get(`${E2E_SERVERS.base}/inbox`, { maxRedirects: 0 });
    expect(res.status()).toBe(200);
  });

  test("mock con rol operador: /inbox responde 200", async ({ request }) => {
    const res = await request.get(`${E2E_SERVERS.operador}/inbox`, { maxRedirects: 0 });
    expect(res.status()).toBe(200);
  });
});
