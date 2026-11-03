import { test, expect } from "@playwright/test";

test.use({ storageState: { cookies: [], origins: [] } });

test.describe("Flujos T1-T7 (modo mock)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/inbox");
  });

  test("T1 - Atender un chat nuevo de un lead y responder una pregunta de precio", async ({
    page,
  }) => {
    // T1: Seleccionar conversación de lead (Lucía Martínez)
    await page.getByText("Lucía Martínez").click();

    // Verificar que se abre la conversación
    await expect(page.getByText("Lucía Martínez")).toBeVisible();

    // Verificar mensaje de pregunta de precio
    await expect(page.getByText("¿cuánto cuesta una mesa de roble?")).toBeVisible();

    // Escribir respuesta
    await page.getByPlaceholder("Escribe un mensaje…").fill("El precio es 450 EUR");
    await page.getByRole("button", { name: "Enviar" }).click();

    // Verificar que el mensaje se envió
    await expect(page.getByText("El precio es 450 EUR")).toBeVisible();
  });

  test("T2 - Tomar un chat de la IA y escribir manualmente", async ({ page }) => {
    // T2: Seleccionar conversación en modo IA (conv-001)
    await page.getByText("Lucía Martínez").click();

    // Cambiar automode a HUMAN
    await page.getByRole("button", { name: /IA|H/ }).click();

    // Verificar que el modo cambió a Humano
    await expect(page.getByText("Humano")).toBeVisible();

    // Escribir mensaje manual
    await page.getByPlaceholder("Escribe un mensaje…").fill("Respuesta manual del agente");
    await page.getByRole("button", { name: "Enviar" }).click();

    await expect(page.getByText("Respuesta manual del agente")).toBeVisible();
  });

  test("T3 - Aprobar o editar un borrador de la IA que requiere aprobación", async ({
    page,
  }) => {
    // T3: Seleccionar conversación con borrador IA (conv-003, Miguel Torres)
    await page.getByText("Miguel Torres").click();

    // Verificar que hay un borrador pendiente
    await expect(page.getByText("Borrador pendiente")).toBeVisible();

    // Aprobar el borrador
    await page.getByRole("button", { name: /aprobar/i }).click();

    await expect(page.getByText("Borrador aprobado")).toBeVisible();
  });

  test("T4 - Recuperarse de un envío fallido", async ({ page }) => {
    // T4: Buscar una conversación con error de envío
    await page.getByPlaceholder("Buscar contactos…").fill("fallido");

    // Seleccionar conversación con mensaje fallido
    await page.getByText("fallido").first().click();

    // Verificar estado de error
    await expect(page.getByText("Fallido")).toBeVisible();

    // Reintentar envío
    await page.getByRole("button", { name: "Reintentar" }).click();

    // Verificar que el estado cambió
    await expect(page.getByText("Enviado")).toBeVisible();
  });

  test("T5 - Encontrar un cliente con Cmd+K y mover su etapa en el pipeline", async ({
    page,
  }) => {
    // T5: Abrir buscador Cmd+K
    await page.keyboard.press("Meta+k");

    // Buscar cliente
    await page.getByPlaceholder("Buscar contactos…").fill("Carlos");

    // Seleccionar cliente de resultados
    await page.getByText("Carlos Ruiz").click();

    // Abrir panel de contexto (ya está abierto al seleccionar)
    // Mover etapa en el pipeline
    await page.getByRole("button", { name: /etapa|pipeline/i }).click();
    await page.getByText("Presupuesto").click();

    // Verificar que la etapa cambió
    await expect(page.getByText("Presupuesto")).toBeVisible();
  });

  test("T6 - Crear una cotización desde una conversación", async ({ page }) => {
    // T6: Seleccionar conversación (Lucía Martínez)
    await page.getByText("Lucía Martínez").click();

    // Crear cotización
    await page.getByRole("button", { name: /cotización/i }).click();

    // Llenar ítems
    await page.getByPlaceholder("Ítem…").fill("Mesa de roble");
    await page.getByPlaceholder("Precio…").fill("45000");

    // Enviar cotización
    await page.getByRole("button", { name: /enviar cotización/i }).click();

    await expect(page.getByText("Cotización enviada")).toBeVisible();
  });

  test("T7 - Entender por qué la IA escaló una conversación", async ({ page }) => {
    // T7: Seleccionar conversación escalada (Carlos Ruiz - cliente enojado)
    await page.getByText("Carlos Ruiz").click();

    // Verificar indicador de escalado
    await expect(page.getByText("Escalado a agente humano")).toBeVisible();

    // Verificar motivo en panel de contexto
    await expect(page.getByText("sentiment hostile")).toBeVisible();
  });
});
