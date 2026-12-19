import { expect, test } from "@playwright/test";
import { E2E_SERVERS } from "./helpers";

/* Examen QA (docs/qa/examen-qa.md, sección 8 · Navegación por rol). Casos NAV-01 a NAV-05.
   El servidor base entra como propietario (admin por defecto); el servidor `operador` fija
   MOCK_SESSION_ROLE=operador. Los grupos que el rol no puede usar se OCULTAN, no se deshabilitan. */

const ADMIN = E2E_SERVERS.base;
const OPERADOR = E2E_SERVERS.operador;

test.describe("Examen · navegación por rol", () => {
  test("NAV-01 propietario: ve los grupos Configurar y Admin con sus enlaces", async ({ page }) => {
    await page.goto(`${ADMIN}/inbox`);
    const configurar = page.getByRole("group", { name: "Configurar" });
    const admin = page.getByRole("group", { name: "Admin" });
    await expect(configurar).toBeVisible();
    await expect(admin).toBeVisible();
    await expect(configurar.getByRole("link", { name: "Canales" })).toBeVisible();
    await expect(admin.getByRole("link", { name: /Salud|Estado/ })).toBeVisible();
  });

  test("NAV-02 operador: los grupos Configurar y Admin no aparecen (se ocultan)", async ({ page }) => {
    await page.goto(`${OPERADOR}/inbox`);
    const nav = page.getByRole("navigation", { name: "Navegación principal" });
    await expect(nav.getByRole("link", { name: "Bandeja" })).toBeVisible();
    // Catálogo es de lectura (inbox:read) y va en el grupo Operar (CG-36). Como ningún ítem de
    // Configurar es de lectura, el grupo entero se oculta para el operador.
    await expect(page.getByRole("group", { name: "Operar" }).getByRole("link", { name: "Catálogo" })).toBeVisible();
    await expect(page.getByRole("group", { name: "Configurar" })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Admin" })).toHaveCount(0);
    // Ocultos del todo: ni siquiera aparecen deshabilitados.
    await expect(nav.getByRole("link", { name: "Canales" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Ajustes" })).toHaveCount(0);
  });

  test("NAV-03 operador: las rutas de administración no responden 200 si entra directamente", async ({ request }) => {
    for (const path of ["/admin/health", "/canales", "/sources", "/settings"]) {
      const res = await request.get(`${OPERADOR}${path}`, { maxRedirects: 0 });
      expect(res.status(), `${path} no debe servir contenido de admin a un operador`).not.toBe(200);
    }
  });

  test("NAV-04 propietario: un único landmark de navegación visible en escritorio", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${ADMIN}/inbox`);
    const visibleNavs = page.getByRole("navigation").filter({ visible: true });
    await expect(visibleNavs).toHaveCount(1);
    await expect(visibleNavs.first()).toHaveAccessibleName("Navegación principal");
  });

  test("NAV-05 móvil (375 px): la navegación está en el menú y solo hay un nav al abrirlo", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`${ADMIN}/inbox`);
    // Con el menú cerrado no hay ningún nav visible: la navegación vive en el panel lateral.
    await expect(page.getByRole("navigation").filter({ visible: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Abrir menú de navegación" }).click();
    const visibleNavs = page.getByRole("navigation").filter({ visible: true });
    await expect(visibleNavs).toHaveCount(1);
    await expect(visibleNavs.getByRole("link", { name: "Bandeja" })).toBeVisible();
  });
});
