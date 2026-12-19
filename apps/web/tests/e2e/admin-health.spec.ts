import { expect, test } from "@playwright/test";
import { E2E_SERVERS } from "./helpers";

/* E12 · /admin/health: estados y conteos del servidor mock. No debe mostrar datos de negocio
   ni valores de configuración. */

const BASE = E2E_SERVERS.base;

test.describe("E12 · /admin/health", () => {
  test("responde 200 con las cinco secciones operativas", async ({ request }) => {
    const res = await request.get(`${BASE}/admin/health`);
    expect(res.status()).toBe(200);
    const html = await res.text();
    for (const heading of [
      "Estado del sistema",
      "Modo de datos",
      "Base de datos",
      "Cola de tareas en segundo plano",
      "Realtime",
      "Presupuesto de IA del día",
    ]) {
      expect(html, heading).toContain(heading);
    }
    expect(html).not.toContain("Pantalla sin autenticación hasta E12");
  });

  test("muestra conteos numéricos de pendientes y dead", async ({ page }) => {
    await page.goto(`${BASE}/admin/health`);
    await expect(page.getByRole("heading", { name: "Cola de tareas en segundo plano" })).toBeVisible();
    await expect(page.locator('[data-count="dead"]')).toHaveText(/^\d+$/);
    await expect(page.locator('[data-count="pending"]')).toHaveText(/^\d+$/);
    await expect(page.locator('[data-count="dead"]')).toHaveText("0");
  });

  test("no expone nombres de contactos, identificadores de organización ni valores de configuración", async ({ request }) => {
    const html = await (await request.get(`${BASE}/admin/health`)).text();
    expect(html).not.toContain("Lucía Martínez");
    expect(html).not.toContain("e0000000-");
    expect(html).not.toMatch(/ENCRYPTION_MASTER_KEY|AUTH_SECRET|DATABASE_URL|ABLY_SECRET/);
    expect(html).not.toMatch(/postgres(ql)?:\/\//);
  });
});
