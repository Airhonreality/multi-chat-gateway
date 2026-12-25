import { test, expect, type Page } from "@playwright/test";
import { conversationRowMatcher, E2E_SERVERS, mutationResponse, sendResponse } from "./helpers";

/**
 * Pruebas de la bandeja en DATA_MODE=mock. Los escenarios de datos llegan con su propio
 * servidor (MOCK_SCENARIO al arrancar); los estados de interfaz, con ?ui=.
 * Los datos son los fixtures de packages/mock: Lucía (IA), Carlos (humano), Elena (IA),
 * Marina (humano), José (IA con borrador pendiente), Raquel (humano con borrador pendiente).
 * Cada prueba que muta datos usa su propio borrador o su propio servidor.
 */

const conversationList = (page: Page) => page.getByTestId("conversation-list");
const conversationRow = (page: Page, name: string) =>
  conversationList(page).getByRole("button", { name: conversationRowMatcher(name) });
const conversationHeading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 2, name, exact: true });
const composer = (page: Page) => page.getByRole("textbox", { name: "Escribe un mensaje…" });
const sendButton = (page: Page) => page.getByRole("button", { name: "Enviar", exact: true });
const messageWith = (page: Page, text: string) => page.getByTestId("message").filter({ hasText: text });

test.describe("Carga y selección", () => {
  test("carga la bandeja con las conversaciones del contenedor y abre la más reciente", async ({ page }) => {
    await page.goto("/inbox");
    await expect(conversationList(page).locator("[data-conversation-id]")).toHaveCount(6);
    await expect(conversationHeading(page, "Lucía Martínez")).toBeVisible();
  });

  test("seleccionar una conversación muestra su hilo desde el contenedor", async ({ page }) => {
    await page.goto("/inbox");
    await conversationRow(page, "Carlos Ruiz").click();
    await expect(conversationHeading(page, "Carlos Ruiz")).toBeVisible();
    await expect(messageWith(page, "quisiera información sobre Carlos")).toBeVisible();
  });
});

test.describe("Envío y estados de entrega", () => {
  test("enviar un mensaje lo deja en Enviado tras el relay del outbox", async ({ page }) => {
    await page.goto("/inbox");
    await composer(page).fill("Gracias por su consulta");
    const posted = sendResponse(page);
    await sendButton(page).click();
    await posted;

    const sent = messageWith(page, "Gracias por su consulta");
    await expect(sent).toHaveAttribute("data-status", "sent");
    await expect(sent.getByText("Enviado", { exact: true })).toBeVisible();
    await expect(composer(page)).toHaveValue("");
  });

  test("fallo de envío muestra Fallido y Reintentar; cada reintento crea un intento nuevo", async ({ page }) => {
    // Plazo propio: el primer envío y cada reintento compilan la ruta en next dev a demanda, y con los 11
    // servidores en marcha ese primer POST supera los 30 s del plazo por defecto de la prueba.
    test.setTimeout(120_000);
    // envio-fallido: 1.er y 2.º envío permanentes, 3.º correcto (los transitorios se prueban en packages/mock).
    await page.goto(`${E2E_SERVERS.envioFallido}/inbox`);
    // Calentamiento: la página está hidratada (lista cargada) antes de pulsar Enviar.
    await expect(conversationList(page).locator("[data-conversation-id]")).toHaveCount(6);
    await composer(page).fill("Mensaje que fallará");
    const posted = sendResponse(page);
    await sendButton(page).click();
    await posted;

    const attempts = messageWith(page, "Mensaje que fallará");
    await expect(attempts).toHaveCount(1);
    await expect(attempts.first()).toHaveAttribute("data-status", "failed");
    await expect(attempts.first().getByText("Fallido", { exact: true })).toBeVisible();

    const RETRY = /\/api\/inbox\/messages\/[^/]+\/retry$/;
    const firstRetry = mutationResponse(page, RETRY);
    await attempts.last().getByRole("button", { name: "Reintentar", exact: true }).click();
    await firstRetry;
    await expect(attempts).toHaveCount(2);
    await expect(attempts.last()).toHaveAttribute("data-status", "failed");

    const secondRetry = mutationResponse(page, RETRY);
    await attempts.last().getByRole("button", { name: "Reintentar", exact: true }).click();
    await secondRetry;
    await expect(attempts).toHaveCount(3);
    await expect(attempts.last()).toHaveAttribute("data-status", "sent");
  });

  // Intención ajustada (CG-01): ya no hay botón "Comprobar estado" en un mensaje que el servidor no puede
  // consultar. Se comprueba que el aviso explica qué hacer y que el mensaje no se reenvía ni se duplica.
  test("resultado desconocido no se reenvía: el aviso pide comprobarlo y no hay botón de reenvío", async ({ page }) => {
    // Mismo motivo que la prueba anterior: el POST de envío lo compila next dev a demanda y supera el plazo
    // por defecto de 30 s bajo carga. Se amplía solo esta prueba; la aserción no cambia.
    test.setTimeout(120_000);
    await page.goto(`${E2E_SERVERS.envioDesconocido}/inbox`);
    // Calentamiento: la página está hidratada (lista cargada) antes de pulsar Enviar.
    await expect(conversationList(page).locator("[data-conversation-id]")).toHaveCount(6);
    await composer(page).fill("Mensaje sin confirmar");
    const posted = sendResponse(page);
    await sendButton(page).click();
    await posted;

    const msg = messageWith(page, "Mensaje sin confirmar");
    await expect(msg).toHaveAttribute("data-status", "unknown");
    await expect(msg.getByRole("button", { name: "Comprobar estado", exact: true })).toHaveCount(0);
    await expect(msg.getByText("No sabemos si llegó. No lo reenvíes sin comprobarlo en tu teléfono.")).toBeVisible();
    await expect(messageWith(page, "Mensaje sin confirmar")).toHaveCount(1);
  });
});

test.describe("Acciones de conversación", () => {
  test("cambiar el modo de una conversación actualiza el botón de modo", async ({ page }) => {
    // Marina (humano) no recibe envíos en el resto de pruebas: su versión no cambia en paralelo.
    await page.goto("/inbox");
    await conversationRow(page, "Marina López").click();
    const toggled = mutationResponse(page, /\/api\/inbox\/conversations\/[^/]+\/automode$/);
    await page.getByRole("button", { name: "Pasar a modo IA", exact: true }).click();
    await toggled;
    await expect(page.getByRole("button", { name: "Pasar a modo humano", exact: true })).toBeVisible();
  });

  test("un borrador pendiente de la IA se puede aprobar y pasa a mensaje enviado", async ({ page }) => {
    await page.goto("/inbox");
    await conversationRow(page, "Raquel Fernández").click();
    await expect(page.getByText("Borrador pendiente de aprobación", { exact: true })).toBeVisible();

    const decided = mutationResponse(page, /\/api\/inbox\/drafts\/[^/]+\/decision$/);
    await page.getByRole("button", { name: "Aprobar", exact: true }).click();
    await decided;
    await expect(page.getByText("Borrador pendiente de aprobación", { exact: true })).toHaveCount(0);
    await expect(messageWith(page, "Le confirmo la fecha de entrega")).toHaveAttribute("data-status", "sent");
  });

  test("ventana cerrada deshabilita el composer y explica por qué", async ({ page }) => {
    await page.goto(`${E2E_SERVERS.ventanaCerrada}/inbox`);
    await expect(composer(page)).toBeDisabled();
    await expect(page.getByText("La ventana de 24 h está cerrada: responde cuando el cliente escriba de nuevo.", { exact: true })).toBeVisible();
  });

  test("la IA escribiendo muestra el paso en curso", async ({ page }) => {
    await page.goto("/inbox?ui=ia-escribiendo");
    const status = page.getByRole("status").filter({ hasText: "La IA está escribiendo" });
    await expect(status).toContainText("Redactando la respuesta");
  });

  test("un conflicto de automode se muestra y se puede descartar", async ({ page }) => {
    await page.goto(`${E2E_SERVERS.conflictoAutomode}/inbox`);
    const alert = page.getByRole("alert").filter({ hasText: "Conflicto de modo automático" });
    await expect(alert).toBeVisible();
    await alert.getByRole("button", { name: "Entendido", exact: true }).click();
    await expect(alert).toHaveCount(0);
  });
});

test.describe("Estados de la bandeja", () => {
  test("bandeja vacía muestra el mensaje y ninguna conversación", async ({ page }) => {
    await page.goto(`${E2E_SERVERS.inboxVacia}/inbox`);
    await expect(page.getByText("No hay conversaciones.", { exact: true })).toBeVisible();
    await expect(page.getByText("Selecciona una conversación para verla.", { exact: true })).toBeVisible();
    await expect(conversationList(page).locator("[data-conversation-id]")).toHaveCount(0);
  });

  test("carga muestra el estado de carga y después la lista", async ({ page }) => {
    await page.goto("/inbox?ui=cargando");
    await expect(page.getByRole("status").filter({ hasText: "Cargando conversaciones" })).toBeVisible();
    await expect(conversationList(page).locator("[data-conversation-id]")).toHaveCount(6, { timeout: 5000 });
  });

  test("error de carga ofrece reintentar", async ({ page }) => {
    await page.goto("/inbox?ui=error");
    await expect(page.getByRole("alert").filter({ hasText: "No se pudieron cargar las conversaciones." })).toBeVisible();
    await page.getByRole("button", { name: "Reintentar", exact: true }).click();
    await expect(conversationList(page).locator("[data-conversation-id]")).toHaveCount(6);
  });

  test("desconectado muestra el aviso de conexión", async ({ page }) => {
    await page.goto("/inbox?ui=desconectado");
    await expect(page.getByRole("alert").filter({ hasText: "No hay conexión con el servidor" })).toBeVisible();
  });

  test("lista virtualizada solo monta las filas visibles de 500 conversaciones", async ({ page }) => {
    await page.goto("/inbox?ui=volumen");
    const rows = conversationList(page).locator("[data-conversation-id]");
    await expect(rows.first()).toBeVisible();
    const mounted = await rows.count();
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(60);

    await conversationList(page).evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(conversationRow(page, "Pablo Gómez 500")).toBeVisible();
  });
});

test.describe("Cmd+K", () => {
  test("Ctrl/Cmd+K abre la paleta y navega a una conversación", async ({ page }) => {
    await page.goto("/inbox");
    // Precondición explícita: la conversación activa al cargar depende del orden, así que se elige Lucía.
    await conversationRow(page, "Lucía Martínez").click();
    await expect(conversationHeading(page, "Lucía Martínez")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.getByRole("combobox").fill("Carlos");
    // La conversación va antes que el contacto homónimo en la paleta: se elige la primera opción.
    await page.getByRole("option", { name: /Carlos Ruiz/ }).first().click();

    await expect(dialog).toHaveCount(0);
    await expect(conversationHeading(page, "Carlos Ruiz")).toBeVisible();
  });

  test("Escape cierra la paleta sin cambiar de conversación", async ({ page }) => {
    await page.goto("/inbox");
    // Precondición explícita: la conversación activa al cargar depende del orden, así que se elige Lucía.
    await conversationRow(page, "Lucía Martínez").click();
    await expect(conversationHeading(page, "Lucía Martínez")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(conversationHeading(page, "Lucía Martínez")).toBeVisible();
  });
});

test.describe("Responsive tableta", () => {
  test.use({ viewport: { width: 900, height: 1000 } });

  test("en tableta se ven la lista y la conversación, sin panel de contexto", async ({ page }) => {
    await page.goto("/inbox");
    await expect(page.getByRole("complementary", { name: "Lista de conversaciones" })).toBeVisible();
    await conversationRow(page, "Lucía Martínez").click();
    await expect(conversationHeading(page, "Lucía Martínez")).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Ficha del contacto" })).toBeHidden();
  });
});

test.describe("Responsive escritorio", () => {
  test("en escritorio se ven las tres columnas", async ({ page }) => {
    await page.goto("/inbox");
    await expect(page.getByRole("complementary", { name: "Lista de conversaciones" })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Ficha del contacto" })).toBeVisible();
  });
});
