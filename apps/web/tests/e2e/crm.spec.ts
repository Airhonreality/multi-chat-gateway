import { test, expect } from "@playwright/test";
import { conversationRowMatcher, mutationResponse } from "./helpers";

/**
 * CRM (E11) en DATA_MODE=mock, servidor base. Flujo T5 de E4: encontrar un cliente con Cmd+K y
 * mover su etapa. Cambio de flujo aprobado: requiere revisión de E4 (docs/archivo/e11-crm.md).
 * Datos: Raquel Fernández está en Lead; Pablo Díez, en En produccion (fixtures de packages/mock).
 * Cada prueba que muta usa su propio contacto y el servidor base no comparte estado con otras pruebas
 * que muevan etapas.
 */

const RAQUEL_ID = "c0000006-0006-4006-8006-c00000000006";
const PABLO_ID = "c0000007-0007-4007-8007-c00000000007";
const LEAD_STAGE_ID = "50000000-0001-4000-8000-000000000001";

const palette = (page: import("@playwright/test").Page) => page.getByRole("dialog");
const panel = (page: import("@playwright/test").Page) => page.getByRole("complementary", { name: "Ficha del contacto" });

/**
 * Espera a que la bandeja esté hidratada antes de pulsar atajos (evita la carrera de la primera carga).
 * La señal es la fila de una conversación de la lista, no el encabezado: la conversación activa al
 * cargar depende del orden por última actividad y no se fija aquí.
 */
async function openPalette(page: import("@playwright/test").Page) {
  await page.goto("/inbox");
  await expect(page.getByTestId("conversation-list").getByRole("button", { name: conversationRowMatcher("Lucía Martínez") })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette(page)).toBeVisible();
}

test.describe("CRM: T5 · encontrar cliente con Cmd+K y mover su etapa", () => {
  test("Cmd+K encuentra al cliente, ofrece solo etapas válidas, mueve la etapa y audita el cambio", async ({ page, request }) => {
    await openPalette(page);

    await page.getByRole("combobox").fill("Raquel");
    await page.getByTestId("palette-contact").filter({ hasText: "Raquel Fernández" }).click();
    await expect(palette(page).getByText("Mover etapa de Raquel Fernández")).toBeVisible();

    // El clic dispara el POST de cambio de etapa. Se espera su respuesta (listener antes del clic), como en
    // bandeja.spec.ts: la primera petición a la ruta la compila next dev y la comprobación no debe adelantarse.
    const staged = mutationResponse(page, /\/api\/crm\/contacts\/[^/]+\/stage$/);
    await page.getByTestId("palette-stage").filter({ hasText: "Presupuesto" }).click();
    await staged;
    await expect(palette(page)).toHaveCount(0);

    // La ficha muestra la conversación abierta: se abre la de Raquel para ver la etapa nueva.
    await page.getByTestId("conversation-list").getByRole("button", { name: conversationRowMatcher("Raquel Fernández") }).click();
    await expect(panel(page)).toContainText("Presupuesto");

    const detail = await (await request.get(`/api/crm/contacts/${RAQUEL_ID}`)).json();
    expect(detail.contact.stageName).toBe("Presupuesto");
    expect(detail.contact.segment).toBe("in_progress");
    expect(detail.audit[0]).toMatchObject({
      action: "contact.stage.changed",
      actorType: "user",
      before: { stageId: LEAD_STAGE_ID, stageKind: "lead" },
      after: { stageKind: "quote" },
    });
  });

  test("las etapas no permitidas aparecen deshabilitadas y el servidor rechaza la transición", async ({ page, request }) => {
    await openPalette(page);
    await page.getByRole("combobox").fill("Pablo");
    await page.getByTestId("palette-contact").filter({ hasText: "Pablo Díez" }).click();

    const lead = page.getByTestId("palette-stage").filter({ hasText: "Lead" });
    await expect(lead).toHaveAttribute("data-allowed", "false");
    await expect(lead).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId("palette-stage").filter({ hasText: "Entregado" })).toHaveAttribute("data-allowed", "true");

    const rejected = await request.post(`/api/crm/contacts/${PABLO_ID}/stage`, { data: { toStageId: LEAD_STAGE_ID } });
    expect(rejected.status()).toBe(409);
    expect((await rejected.json()).error.code).toBe("INVALID_TRANSITION");
  });

  test("la búsqueda de contactos necesita al menos dos letras", async ({ page }) => {
    await openPalette(page);
    await page.getByRole("combobox").fill("R");
    await expect(palette(page).getByText("Escribe al menos dos letras")).toBeVisible();
    await expect(page.getByTestId("palette-contact")).toHaveCount(0);
  });
});
