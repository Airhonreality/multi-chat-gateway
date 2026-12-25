import { expect, test } from "@playwright/test";
import { E2E_SERVERS } from "./helpers";
import { PG_URL } from "./pg-helpers";

/* Examen QA (docs/qa/examen-qa.md, sección 10 · Responsive). Casos RES-01 a RES-04.
   Cada página debe caber en el ancho de la ventana: sin desbordamiento horizontal. Se permite 1 px
   de redondeo de subpíxeles. Ventanas: 375 px (móvil), 768 px (tablet), 1440 px (escritorio). */

const BASE = E2E_SERVERS.base;
const WIDTHS = [375, 768, 1440] as const;
// RES-03 (/sources) no tiene página propia: src/app/sources/page.tsx hace redirect() siempre a /canales,
// así que medir /sources evaluaba el DOM de /canales durante la navegación. Se retira de la lista y su
// caso queda cubierto por RES-04, que mide /canales directamente.
const PAGES = [
  { id: "RES-01", path: "/acceso" },
  { id: "RES-02", path: "/inbox" },
  { id: "RES-04", path: "/canales" },
] as const;

test.describe("Examen · responsive: sin desbordes horizontales", () => {
  for (const { id, path } of PAGES) {
    for (const width of WIDTHS) {
      test(`${id} ${path} a ${width} px no desborda`, async ({ page }) => {
        // /acceso con formulario real: servidor livePg (necesita base de datos).
        test.skip(path === "/acceso" && !PG_URL, "requiere DATABASE_URL (Postgres local)");
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${path === "/acceso" ? E2E_SERVERS.livePg : BASE}${path}`);
        await page.waitForLoadState("networkidle");
        const overflow = await page.evaluate(() => {
          const root = document.documentElement;
          return { scroll: root.scrollWidth, client: root.clientWidth };
        });
        expect(overflow.scroll - overflow.client, `scrollWidth ${overflow.scroll} > clientWidth ${overflow.client}`).toBeLessThanOrEqual(1);
      });
    }
  }
});
