import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { conversationRowMatcher, E2E_SERVERS, sendResponse } from "./helpers";

/*
 * Plan maestro de usabilidad, paquete WS-G (M-14).
 * Informe de clics y tiempo hasta el primer resultado para T0 y T1. Escribe
 * test-results/ux-metrics.json (ignorado por git: /test-results/).
 *
 * Alcance honesto de cada medida (modo mock, sin WhatsApp real):
 * - T1: desde /inbox hasta "Enviado" de una respuesta a un lead (Carlos Ruiz).
 * - T0: desde el estado vacío de la bandeja hasta la tarjeta de WhatsApp con "Comprobar" (el botón
 *   solo consulta si hay equipos pendientes; el gateway lo arranca el servicio del host). El código y la aprobación reales (Conectado y Sincronizar) necesitan un gateway real y quedan
 *   como prueba manual (CAN-04/05).
 * Los clics se cuentan con un listener de captura en la página; el tiempo, con Date.now().
 * Depende de WS-A (estado de envío, cabecera) y de WS-C (asistente de WhatsApp) para el paso 1.
 */

declare global {
  interface Window {
    __uxClicks?: number;
  }
}

async function installClickCounter(page: Page) {
  await page.addInitScript(() => {
    window.__uxClicks = 0;
    document.addEventListener("click", () => {
      window.__uxClicks = (window.__uxClicks ?? 0) + 1;
    }, true);
  });
}

async function clicks(page: Page): Promise<number> {
  return page.evaluate(() => window.__uxClicks ?? 0);
}

type TaskMetric = { tarea: string; clics: number; segundos: number; alcanzado: boolean };

test.describe.configure({ mode: "serial" });

test("informe de clics y tiempo para T0 y T1", async ({ page }) => {
  // Dos recorridos con páginas nuevas: la primera visita a cada ruta la compila `next dev` (ver helpers.ts),
  // y el plazo de 30 s por defecto no cubre ambos bajo carga. El plazo de cada expect no cambia.
  test.setTimeout(120_000);
  const resultados: TaskMetric[] = [];

  // T1: responder a un lead desde la bandeja (servidor base, mock).
  await installClickCounter(page);
  await page.goto("/inbox");
  const t1Inicio = Date.now();
  const clicsT1Inicio = await clicks(page);
  await page
    .getByTestId("conversation-list")
    .getByRole("button", { name: conversationRowMatcher("Carlos Ruiz") })
    .click();
  await page.getByRole("textbox", { name: "Escribe un mensaje…" }).fill("Le confirmo el precio solicitado");
  const posted = sendResponse(page);
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  await posted;
  const enviado = page
    .getByTestId("message")
    .filter({ hasText: "Le confirmo el precio solicitado" })
    .getByText("Enviado", { exact: true });
  let t1Ok = true;
  try {
    await expect(enviado).toBeVisible();
  } catch {
    t1Ok = false;
  }
  resultados.push({
    tarea: "T1",
    clics: (await clicks(page)) - clicsT1Inicio,
    segundos: Math.round((Date.now() - t1Inicio) / 100) / 10,
    alcanzado: t1Ok,
  });

  // T0: desde la bandeja vacía hasta el paso 1 del asistente de WhatsApp.
  const pageT0 = await page.context().newPage();
  await installClickCounter(pageT0);
  await pageT0.goto(`${E2E_SERVERS.inboxVacia}/inbox`);
  const t0Inicio = Date.now();
  const altaWhatsapp = pageT0.getByRole("link", { name: "Conectar WhatsApp", exact: true })
    .or(pageT0.getByRole("button", { name: "Conectar WhatsApp", exact: true }));
  await altaWhatsapp.first().click();
  let t0Ok = true;
  try {
    // Tarjeta de WhatsApp en "Sin conectar": "Comprobar" es la única acción principal (no lanza ningún proceso).
    await expect(pageT0.getByRole("heading", { name: "WhatsApp", exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(pageT0.getByRole("button", { name: "Comprobar", exact: true })).toBeVisible();
  } catch {
    t0Ok = false;
  }
  resultados.push({
    tarea: "T0 (hasta paso 1)",
    clics: await clicks(pageT0),
    segundos: Math.round((Date.now() - t0Inicio) / 100) / 10,
    alcanzado: t0Ok,
  });
  await pageT0.close();

  const dir = path.resolve(__dirname, "../../test-results");
  mkdirSync(dir, { recursive: true });
  const salida = path.join(dir, "ux-metrics.json");
  writeFileSync(
    salida,
    JSON.stringify({ metrica: "M-14", generado: new Date().toISOString(), modo: "mock", tareas: resultados }, null, 2),
  );
  expect(resultados).toHaveLength(2);
});
