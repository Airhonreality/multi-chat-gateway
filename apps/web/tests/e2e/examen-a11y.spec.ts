import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_SERVERS } from "./helpers";
import { PG_URL, marcarInstalacionCompletada } from "./pg-helpers";

/* Examen QA (docs/qa/examen-qa.md, secciones 9, 11 y 12). Casos A11Y-01, A11Y-03 a A11Y-06,
   SEG-04, SEG-05 y REG-01. El contraste de los tokens (A11Y-02) va en unit (a11y-contrast.test.ts).
   Sin axe-core en el repositorio: las comprobaciones son explícitas y cada una falla si el
   atributo o el elemento faltan. */

const BASE = E2E_SERVERS.base;
const LIVE = E2E_SERVERS.livePg;
/** Alertas del usuario (excluye el anunciador de rutas de Next, vacío y oculto). */
/** Abre /acceso y espera a que React hidrate el formulario. Antes, el envío sería nativo (GET con la contraseña en la URL). */
async function openAcceso(page: Page, url: string) {
  await page.goto(url);
  await page.waitForFunction(() => {
    const el = document.querySelector("#login-email");
    return !!el && Object.keys(el).some((k) => k.startsWith("__reactProps"));
  });
}

const ALERT = ':not(next-route-announcer) > [role="alert"]';

/** Nombre accesible aproximado: aria-label, texto de aria-labelledby, texto visible o title. */
async function accessibleName(locator: Locator): Promise<string> {
  return locator.evaluate((el) => {
    const label = el.getAttribute("aria-label")?.trim();
    if (label) return label;
    // Etiqueta asociada (<label for> o envolvente): es la fuente habitual del nombre de un campo.
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length > 0) {
      const text = Array.from(labels).map((node) => node.textContent?.trim() ?? "").join(" ").trim();
      if (text) return text;
    }
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
        .join(" ")
        .trim();
      if (text) return text;
    }
    const text = (el.textContent ?? "").trim();
    if (text) return text;
    return el.getAttribute("title")?.trim() ?? "";
  });
}

/** Lista de botones visibles sin nombre accesible. Vacía = correcto. */
async function unnamedVisibleButtons(page: Page): Promise<string[]> {
  const buttons = page.locator("button").filter({ visible: true });
  const count = await buttons.count();
  const unnamed: string[] = [];
  for (let i = 0; i < count; i++) {
    const button = buttons.nth(i);
    const name = await accessibleName(button);
    if (!name) unnamed.push(await button.evaluate((el) => el.outerHTML.slice(0, 160)));
  }
  return unnamed;
}

test.describe("Examen · accesibilidad", () => {
  test.beforeAll(async () => {
    // Instalación completada: sin ella /acceso redirige a /registro (primer uso). Ver pg-helpers.
    if (PG_URL) await marcarInstalacionCompletada(PG_URL);
  });

  test("A11Y-01 botones visibles de la bandeja y de canales tienen nombre accesible", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const path of ["/inbox", "/canales", "/sources"]) {
      await page.goto(`${BASE}${path}`);
      await page.waitForLoadState("networkidle");
      expect(await unnamedVisibleButtons(page), `botones sin nombre en ${path}`).toEqual([]);
    }
  });

  test("A11Y-03 el foco por teclado es visible (outline o sombra de foco)", async ({ page }) => {
    test.skip(!PG_URL, "requiere DATABASE_URL (Postgres local)");
    await openAcceso(page, `${LIVE}/acceso`);
    await page.keyboard.press("Tab");
    const focus = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return null;
      const style = getComputedStyle(el);
      return {
        tag: el.tagName,
        outline: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        shadow: style.boxShadow,
      };
    });
    expect(focus, "ningún elemento recibió el foco").not.toBeNull();
    const visible = focus!.outline !== "none" && focus!.outlineWidth !== "0px";
    const ring = focus!.shadow !== "none" && focus!.shadow !== "";
    expect(visible || ring, `foco sin indicador visible en ${focus!.tag}`).toBe(true);
  });

  test("A11Y-04 un único nav y un único main en la bandeja", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE}/inbox`);
    await expect(page.getByRole("navigation").filter({ visible: true })).toHaveCount(1);
    await expect(page.getByRole("main")).toHaveCount(1);
  });

  test("A11Y-05 un solo h1 y los encabezados no saltan niveles", async ({ page }) => {
    for (const path of ["/inbox", "/canales"]) {
      await page.goto(`${BASE}${path}`);
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("heading", { level: 1 }), `h1 en ${path}`).toHaveCount(1);
      const levels = await page.locator("h1,h2,h3,h4,h5,h6").evaluateAll((els) =>
        els.filter((el) => el.checkVisibility?.() !== false).map((el) => Number(el.tagName.slice(1))),
      );
      for (let i = 1; i < levels.length; i++) {
        expect(levels[i]! - levels[i - 1]!, `salto de encabezado en ${path}: ${levels.join(",")}`).toBeLessThanOrEqual(1);
      }
    }
  });

  test("A11Y-06 cada campo de /acceso tiene etiqueta asociada", async ({ page }) => {
    test.skip(!PG_URL, "requiere DATABASE_URL (Postgres local)");
    await openAcceso(page, `${LIVE}/acceso`);
    const fields = page.locator("input").filter({ visible: true });
    const count = await fields.count();
    expect(count).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < count; i++) {
      const name = await accessibleName(fields.nth(i));
      expect(name, `campo ${i} sin etiqueta`).not.toBe("");
    }
  });

  test("SEG-04 errores y cabeceras sin detalles internos (sin X-Powered-By, sin stack ni SQL)", async ({ request }) => {
    test.skip(!PG_URL, "requiere DATABASE_URL (Postgres local)");
    const page = await request.get(`${LIVE}/acceso`);
    expect(page.headers()["x-powered-by"], "X-Powered-By revela el framework").toBeUndefined();

    const bad = await request.post(`${BASE}/api/inbox/conversations/no-es-un-uuid/messages`, {
      headers: { "content-type": "application/json" },
      data: { texto: 12345 },
    });
    const body = await bad.text();
    expect(body).not.toMatch(/\bat\s+\S+:\d+|SELECT\s|stack/i);
  });

  test("SEG-05 /acceso envía protección contra framing (X-Frame-Options o frame-ancestors)", async ({ request }) => {
    test.skip(!PG_URL, "requiere DATABASE_URL (Postgres local)");
    const res = await request.get(`${LIVE}/acceso`);
    const xfo = res.headers()["x-frame-options"];
    const csp = res.headers()["content-security-policy"] ?? "";
    const protectedFromFraming = Boolean(xfo) || /frame-ancestors/i.test(csp);
    expect(protectedFromFraming, "falta X-Frame-Options o frame-ancestors").toBe(true);
  });

  test("REG-01 /inbox?ui=error no muestra un recuadro de error vacío", async ({ page }) => {
    await page.goto(`${BASE}/inbox?ui=error`);
    await page.waitForLoadState("networkidle");
    const alerts = page.locator(ALERT).filter({ visible: true });
    const count = await alerts.count();
    for (let i = 0; i < count; i++) {
      const text = (await alerts.nth(i).innerText()).trim();
      expect(text.length, `aviso ${i} vacío`).toBeGreaterThan(0);
    }
  });
});
