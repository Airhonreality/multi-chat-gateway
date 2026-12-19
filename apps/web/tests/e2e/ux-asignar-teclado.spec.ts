import { test, expect } from "@playwright/test";
import { conversationRowMatcher } from "./helpers";

/*
 * Plan maestro de usabilidad, paquete WS-G (M-13, CG-26).
 * El control de asignar es alcanzable con Tab y tiene nombre accesible "Asignar a mí".
 * Hoy el control solo se ve con hover: el test falla hasta que WS-A lo haga visible y accesible.
 * Depende de WS-A (cabecera de la conversación).
 */
const MAX_TABS = 80;

test("el control Asignar a mí tiene nombre accesible y se alcanza con Tab", async ({ page }) => {
  await page.goto("/inbox");
  await page
    .getByTestId("conversation-list")
    .getByRole("button", { name: conversationRowMatcher("Lucía Martínez") })
    .click();

  // Cada fila de la lista tiene su propio "Asignar a mí" (sin descripción). El de la cabecera de la
  // conversación activa es el único con la descripción del hint, así que se acota por ella.
  const assign = page.getByRole("button", {
    name: "Asignar a mí",
    exact: true,
    description: "Indica que tú llevas esta conversación. No cambia si responde la IA.",
  });
  await expect(assign).toBeVisible();

  // El foco parte de la fila elegida; se avanza con Tab hasta el control, sin hover.
  for (let i = 0; i < MAX_TABS; i++) {
    if (await assign.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(assign).toBeFocused();
});
