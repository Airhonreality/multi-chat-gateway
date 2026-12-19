import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { conversationRowMatcher, E2E_SERVERS, sendResponse } from "./helpers";

/**
 * Genera las capturas de referencia de cada estado de E3 en docs/ux-review/capturas/.
 * Usa el reloj de Playwright (los temporizadores de la interfaz no avanzan hasta runFor()).
 * Los estados transitorios de envío se fijan reteniendo la respuesta de la API con page.route.
 */
const OUT_DIR = path.resolve(__dirname, "../../../../docs/ux-review/capturas");

const composer = (page: Page) => page.getByRole("textbox", { name: "Escribe un mensaje…" });
const sendButton = (page: Page) => page.getByRole("button", { name: "Enviar", exact: true });
const messageWith = (page: Page, text: string) => page.getByTestId("message").filter({ hasText: text });
const row = (page: Page, name: string) =>
  page.getByTestId("conversation-list").getByRole("button", { name: conversationRowMatcher(name) });

async function capture(page: Page, file: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(OUT_DIR, file), fullPage: false });
}

test.beforeEach(async ({ page }) => {
  await page.clock.install();
  // Las transiciones CSS quedarían a medias con el reloj detenido; las capturas muestran el estado final.
  await page.addInitScript(() => {
    const style = document.createElement("style");
    style.textContent = "*,*::before,*::after{transition:none!important;animation:none!important}";
    document.addEventListener("DOMContentLoaded", () => document.head.appendChild(style));
  });
});

test("captura 01: bandeja vacía", async ({ page }) => {
  await page.goto(`${E2E_SERVERS.inboxVacia}/inbox`);
  await expect(page.getByText("No hay conversaciones.", { exact: true })).toBeVisible();
  await capture(page, "01-vacio.png");
});

test("captura 02: cargando", async ({ page }) => {
  await page.goto("/inbox?ui=cargando");
  await expect(page.getByRole("status").filter({ hasText: "Cargando conversaciones" })).toBeVisible();
  await capture(page, "02-cargando.png");
});

test("captura 03: error de carga", async ({ page }) => {
  await page.goto("/inbox?ui=error");
  await expect(page.getByRole("alert").filter({ hasText: "No se pudieron cargar" })).toBeVisible();
  await capture(page, "03-error.png");
});

test("captura 04: desconectado", async ({ page }) => {
  await page.goto("/inbox?ui=desconectado");
  await expect(page.getByRole("alert").filter({ hasText: "No hay conexión" })).toBeVisible();
  await capture(page, "04-desconectado.png");
});

test("captura 05: ventana cerrada", async ({ page }) => {
  await page.goto(`${E2E_SERVERS.ventanaCerrada}/inbox`);
  await expect(page.getByText("La ventana de 24 h está cerrada: responde cuando el cliente escriba de nuevo.", { exact: true })).toBeVisible();
  await capture(page, "05-ventana-cerrada.png");
});

test("captura 06 y 07: envío en curso y enviado", async ({ page }) => {
  // La respuesta de la API se retiene hasta soltarla: el estado "Enviando" queda fijado.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/inbox/conversations/*/messages", async (route) => {
    await gate;
    await route.continue();
  });

  await page.goto("/inbox");
  await composer(page).fill("Le confirmo el precio de 450 EUR");
  await sendButton(page).click();
  const msg = messageWith(page, "Le confirmo el precio");
  await expect(msg).toHaveAttribute("data-status", "sending");
  await capture(page, "06-envio-en-curso.png");

  release();
  await expect(msg).toHaveAttribute("data-status", "sent");
  await capture(page, "07-enviado.png");
});

test("captura 08: envío fallido con reintento", async ({ page }) => {
  await page.goto(`${E2E_SERVERS.capturaEnvioFallido}/inbox`);
  await composer(page).fill("Mensaje que fallará");
  const posted = sendResponse(page);
  await sendButton(page).click();
  await posted;
  const msg = messageWith(page, "Mensaje que fallará");
  await expect(msg).toHaveAttribute("data-status", "failed");
  await capture(page, "08-fallido.png");
});

test("captura 09: resultado desconocido", async ({ page }) => {
  await page.goto(`${E2E_SERVERS.capturaEnvioDesconocido}/inbox`);
  await composer(page).fill("Mensaje sin confirmar");
  const posted = sendResponse(page);
  await sendButton(page).click();
  await posted;
  const msg = messageWith(page, "Mensaje sin confirmar");
  await expect(msg).toHaveAttribute("data-status", "unknown");
  await capture(page, "09-desconocido.png");
});

test("captura 10: borrador pendiente", async ({ page }) => {
  await page.goto("/inbox");
  await row(page, "José Sánchez").click();
  await expect(page.getByText("Borrador pendiente de aprobación", { exact: true })).toBeVisible();
  await capture(page, "10-borrador-pendiente.png");
});

test("captura 11: IA escribiendo", async ({ page }) => {
  await page.goto("/inbox?ui=ia-escribiendo");
  await expect(page.getByRole("status").filter({ hasText: "La IA está escribiendo" })).toBeVisible();
  await capture(page, "11-ia-escribiendo.png");
});

test("captura 12: conflicto de automode", async ({ page }) => {
  await page.goto(`${E2E_SERVERS.conflictoAutomode}/inbox`);
  await expect(page.getByRole("alert").filter({ hasText: "Conflicto de modo automático" })).toBeVisible();
  await capture(page, "12-conflicto-automode.png");
});

test("captura 13: paleta Ctrl/Cmd+K", async ({ page }) => {
  await page.goto("/inbox");
  await expect(row(page, "Lucía Martínez")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture(page, "13-cmd-k.png");
});

test("captura 14: lista de volumen (500)", async ({ page }) => {
  await page.goto("/inbox?ui=volumen");
  await expect(row(page, "Ana García 1")).toBeVisible();
  await capture(page, "14-volumen-500.png");
});

test("captura 15: tableta", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 1000 });
  await page.goto("/inbox");
  await expect(row(page, "Carlos Ruiz")).toBeVisible();
  await capture(page, "15-tableta.png");
});
