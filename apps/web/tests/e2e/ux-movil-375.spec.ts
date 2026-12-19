import { test, expect } from "@playwright/test";
import { conversationRowMatcher } from "./helpers";

/*
 * Plan maestro de usabilidad, paquete WS-G (M-11, CG-05).
 * A 375 px la lista de conversaciones debe ser visible y una conversación abrible en 2 toques.
 * Hoy la columna de lista es "hidden ... md:flex" (three-column-inbox.tsx): el test falla hasta que
 * WS-A ofrezca la lista en móvil. Depende de WS-A.
 */
test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

test("a 375 px la lista es visible y una conversación se abre en 2 toques", async ({ page }) => {
  await page.goto("/inbox");

  const list = page.getByTestId("conversation-list");
  await expect(list).toBeVisible();

  // Toque 1: la fila de la conversación. Toque 2 (si hace falta): el control de apertura de la lista.
  const row = list.getByRole("button", { name: conversationRowMatcher("Carlos Ruiz") });
  await expect(row).toBeVisible();
  await row.tap();

  await expect(page.getByRole("heading", { level: 2, name: "Carlos Ruiz", exact: true })).toBeVisible();
});
