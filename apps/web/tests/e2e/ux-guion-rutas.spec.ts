import { test, expect, type Page } from "@playwright/test";
import { conversationRowMatcher } from "./helpers";

/*
 * Plan maestro de usabilidad, paquete WS-G (M-15, CG-12).
 * Cada tarea del guion (docs/ux-review/guion-pruebas-T1-T7.md, tabla de disponibilidad) tiene una
 * ruta ejecutable o está marcada como no disponible. T1, T2 y T4 están cubiertas por bandeja.spec.ts
 * y no se repiten aquí. Aquí van las rutas que el guion describe y que WS-B cambia:
 * - T3 (editar borrador): falla hasta WS-B (CG-10).
 * - T5 (cambiar etapa desde el panel de contexto): falla hasta WS-B (CG-24).
 * - T6 (cotización): no disponible en esta versión (P2). Se omite con motivo.
 * - T7 (motivo del escalado): solo indicador hoy; el motivo completo es WS-B (CG-11).
 */

const conversationRow = (page: Page, name: string) =>
  page.getByTestId("conversation-list").getByRole("button", { name: conversationRowMatcher(name) });

test.describe("M-15 · cada tarea del guion tiene su ruta", () => {
  test("T3: el borrador pendiente se puede editar antes de aprobarlo", async ({ page }) => {
    // José tiene su propio borrador sembrado: el de Raquel lo aprueba bandeja.spec en el mismo servidor.
    await page.goto("/inbox");
    await conversationRow(page, "José Sánchez").click();
    await expect(page.getByText("Borrador pendiente de aprobación", { exact: true })).toBeVisible();
    // Dependencia: WS-B (CG-10). Hoy no hay control de edición del borrador.
    await expect(page.getByRole("button", { name: "Editar", exact: true })).toBeVisible();
  });

  test("T5: el panel de contexto permite cambiar la etapa del cliente", async ({ page }) => {
    await page.goto("/inbox");
    await conversationRow(page, "Carlos Ruiz").click();
    const ficha = page.getByRole("complementary", { name: "Ficha del contacto" });
    await expect(ficha).toBeVisible();
    // Dependencia: WS-B (CG-24). Hoy la etapa solo se cambia desde la paleta (Cmd+K, "Mover etapa").
    await expect(ficha.getByRole("button", { name: /etapa/i }).first()).toBeVisible();
  });

  test("T6: crear una cotización (no disponible en esta versión)", async () => {
    test.skip(true, "T6 no disponible en esta versión: no hay ruta para cotizar (plan maestro, P2)");
  });

  test("T7: la conversación en modo IA muestra el indicador de modo", async ({ page }) => {
    // Solo indicador (parcial). El motivo completo del escalado queda para CG-11 (WS-B).
    await page.goto("/inbox");
    await conversationRow(page, "Lucía Martínez").click();
    await expect(page.getByText("Modo IA", { exact: true }).first()).toBeVisible();
  });
});
