import { test, expect, type Page } from "@playwright/test";
import { conversationRowMatcher, E2E_SERVERS, mutationResponse, sendResponse } from "./helpers";

/*
 * Plan maestro de usabilidad, paquete WS-G (M-09 y M-10).
 * M-09: toda mutación fallida (asignar, cambiar modo, decidir borrador, reintentar) muestra un
 *       role="alert" con texto. Se fuerza el fallo con page.route (409) en modo mock.
 * M-10: el mensaje "Desconocido" no ofrece "Comprobar estado" (no se puede consultar) y explica qué hacer.
 * Dependencias: M-09 necesita CG-09 (WS-A, avisos de la bandeja) y CG-23/CG-10 (WS-B, borrador).
 * Hasta que esos paquetes cierren, estos tests fallan a propósito.
 */

/** Avisos del usuario. Se excluye el anunciador de rutas de Next (role=alert, vacío y oculto). */
const ALERT = ':not(next-route-announcer) > [role="alert"]';
const ASSIGN = /\/api\/inbox\/conversations\/[^/]+\/assign$/;
const AUTOMODE = /\/api\/inbox\/conversations\/[^/]+\/automode$/;
const DECISION = /\/api\/inbox\/drafts\/[^/]+\/decision$/;
const RETRY = /\/api\/inbox\/messages\/[^/]+\/retry$/;

const conversationRow = (page: Page, name: string) =>
  page.getByTestId("conversation-list").getByRole("button", { name: conversationRowMatcher(name) });
const composer = (page: Page) => page.getByRole("textbox", { name: "Escribe un mensaje…" });
/** "Asignar a mí" de la cabecera de la conversación activa (las filas de la lista también lo tienen, sin descripción). */
const assignHeader = (page: Page) =>
  page.getByRole("button", {
    name: "Asignar a mí",
    exact: true,
    description: "Indica que tú llevas esta conversación. No cambia si responde la IA.",
  });

/** Responde 409 a la mutación indicada, sin tocar el servidor. */
async function forceConflict(page: Page, pattern: RegExp) {
  await page.route(pattern, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: "conflict", message: "Conflicto simulado" }),
    }),
  );
}

/** Comprueba que hay un aviso visible y con texto no vacío (no un recuadro vacío). */
async function expectNonEmptyAlert(page: Page) {
  const alerts = page.locator(ALERT);
  await expect(alerts.first()).toBeVisible();
  const text = (await alerts.first().innerText()).trim();
  expect(text.length, "el aviso de error no puede estar vacío").toBeGreaterThan(0);
}

test.describe("M-09 · mutaciones fallidas avisan con role=alert", () => {
  test("asignar: 409 muestra un aviso con texto", async ({ page }) => {
    await forceConflict(page, ASSIGN);
    await page.goto("/inbox");
    await conversationRow(page, "Lucía Martínez").click();
    const answered = mutationResponse(page, ASSIGN);
    await assignHeader(page).click();
    expect((await answered).status()).toBe(409);
    await expectNonEmptyAlert(page);
  });

  test("cambiar modo: 409 muestra un aviso con texto", async ({ page }) => {
    await forceConflict(page, AUTOMODE);
    await page.goto("/inbox");
    // Carlos (humano) y no Marina: la prueba de cambio de modo de bandeja.spec muta a Marina en el servidor base.
    await conversationRow(page, "Carlos Ruiz").click();
    const answered = mutationResponse(page, AUTOMODE);
    await page.getByRole("button", { name: "Pasar a modo IA", exact: true }).click();
    expect((await answered).status()).toBe(409);
    await expectNonEmptyAlert(page);
  });

  test("decidir borrador: 409 muestra un aviso con texto", async ({ page }) => {
    await forceConflict(page, DECISION);
    await page.goto("/inbox");
    // José tiene su propio borrador: el de Raquel lo aprueba bandeja.spec en el mismo servidor base.
    await conversationRow(page, "José Sánchez").click();
    const answered = mutationResponse(page, DECISION);
    await page.getByRole("button", { name: "Aprobar", exact: true }).click();
    expect((await answered).status()).toBe(409);
    await expectNonEmptyAlert(page);
  });

  test("reintentar envío: 409 muestra un aviso con texto", async ({ page }) => {
    // Servidor de envío fallido: el primer envío falla a propósito; el reintento se intercepta.
    await forceConflict(page, RETRY);
    // Servidor propio: la cola de fallos de envio-fallido se consume en orden y bandeja.spec la agota.
    await page.goto(`${E2E_SERVERS.envioFallidoReintento}/inbox`);
    await composer(page).fill("Mensaje para M-09");
    const posted = sendResponse(page);
    await page.getByRole("button", { name: "Enviar", exact: true }).click();
    await posted;
    const msg = page.getByTestId("message").filter({ hasText: "Mensaje para M-09" });
    await expect(msg.first()).toHaveAttribute("data-status", "failed");
    const answered = mutationResponse(page, RETRY);
    await msg.last().getByRole("button", { name: "Reintentar", exact: true }).click();
    expect((await answered).status()).toBe(409);
    await expectNonEmptyAlert(page);
  });
});

/*
 * Intención ajustada (CG-01 y M-10): el botón "Comprobar estado" se retiró porque el servidor no puede
 * consultar el resultado de un envío desconocido. Ahora no debe aparecer ese botón y el mensaje debe
 * explicar qué hacer en su lugar (sin acción muda).
 */
test.describe("M-10 · Desconocido no ofrece Comprobar estado y explica qué hacer", () => {
  test("el mensaje desconocido no tiene botón Comprobar estado y muestra el aviso con texto", async ({ page }) => {
    await page.goto(`${E2E_SERVERS.envioDesconocido}/inbox`);
    await composer(page).fill("Mensaje M-10");
    const posted = sendResponse(page);
    await page.getByRole("button", { name: "Enviar", exact: true }).click();
    await posted;

    const msg = page.getByTestId("message").filter({ hasText: "Mensaje M-10" });
    await expect(msg.first()).toHaveAttribute("data-status", "unknown");
    await expect(msg.first().getByRole("button", { name: "Comprobar estado", exact: true })).toHaveCount(0);
    await expect(
      msg.first().getByText("No sabemos si llegó. No lo reenvíes sin comprobarlo en tu teléfono.", { exact: true }),
    ).toBeVisible();
  });
});
