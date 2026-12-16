import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { openPostgres, memberships } from "@agency/db";
import { authSchema } from "@agency/db/auth-schema";
import { E2E_SERVERS } from "./helpers";
import { PG_URL } from "./pg-helpers";

/* /agentes en navegador (DATA_MODE=live, servidor livePg). Usa la base de desarrollo (DATABASE_URL):
   crea un usuario owner de prueba en la organización que ya tiene agentes y flujos, entra por el
   formulario de /acceso y, al terminar, borra lo que creó y deja `flujo_activo` como estaba.
   Requiere DATABASE_URL; sin ella se salta. Los datos de la base de desarrollo no se modifican salvo
   la activación y desactivación del flujo de la prueba. */

test.skip(!PG_URL, "requiere DATABASE_URL (Postgres 17 local, pnpm db:up)");

const LIVE = E2E_SERVERS.livePg;
const PASSWORD = "contraseña-de-prueba-agentes-e2e";
/** Flujo publicado en la base de desarrollo (seed de demostración). */
const FLUJO = "demo_atencion";
/** Clave maestra de prueba de playwright.config.ts: no debe aparecer nunca en la página. */
const CLAVE_MAESTRA_PRUEBA = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

interface Cuenta {
  userId: string;
  email: string;
  organizationId: string;
  flujoActivoPrevio: boolean;
}

let cuenta: Cuenta;


/** Alta de usuario con credencial y membresía owner en la organización indicada (solo se escriben UUID generados). */
async function crearCuenta(): Promise<Cuenta> {
  if (!PG_URL) throw new Error("falta DATABASE_URL");
  const client = openPostgres(PG_URL, { max: 1 });
  try {
    const filas = (await client.db.execute("select organization_id from flows order by created_at limit 1")) as unknown as Array<{
      organization_id: string;
    }>;
    const organizationId = filas[0]?.organization_id;
    if (!organizationId) throw new Error("la base de desarrollo no tiene flujos: no hay organización con agentes");
    const previo = (await client.db.execute("select count(*)::int as n from app_settings where key = 'flujo_activo'")) as unknown as Array<{
      n: number;
    }>;
    const userId = randomUUID();
    const email = `agentes-e2e-${userId.slice(0, 8)}@example.com`;
    await client.db.insert(authSchema.user).values({ id: userId, name: "Persona de prueba agentes", email });
    await client.db.insert(authSchema.account).values({
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: await hashPassword(PASSWORD),
    });
    await client.db.insert(memberships).values({ organizationId, userId, role: "owner", status: "active" });
    return { userId, email, organizationId, flujoActivoPrevio: (previo[0]?.n ?? 0) > 0 };
  } finally {
    await client.close();
  }
}

/** Borra usuario, credencial, sesiones y membresía creados por la prueba; quita `flujo_activo` si no existía. */
async function borrarCuenta(c: Cuenta): Promise<void> {
  if (!PG_URL) return;
  const client = openPostgres(PG_URL, { max: 1 });
  try {
    if (!c.flujoActivoPrevio) await client.db.execute("delete from app_settings where key = 'flujo_activo'");
    await client.db.execute(`delete from memberships where user_id = '${c.userId}'`);
    await client.db.execute(`delete from session where user_id = '${c.userId}'`);
    await client.db.execute(`delete from account where user_id = '${c.userId}'`);
    await client.db.execute(`delete from "user" where id = '${c.userId}'`);
  } finally {
    await client.close();
  }
}

/**
 * Entra por el formulario de /acceso. El formulario redirige con `window.location.assign(next)` tras el
 * login: con `next=/agentes` la página termina ahí y no hay una navegación en curso que interrumpa la
 * siguiente `goto` (sin esto, la prueba fallaba con ERR_ABORTED).
 */
async function iniciarSesion(page: Page): Promise<void> {
  await page.goto(`${LIVE}/acceso?next=/agentes`);
  // Antes de rellenar: React debe haber hidratado el formulario, si no el clic no dispara el login.
  await page.waitForFunction(() => {
    const el = document.querySelector("#login-email");
    return !!el && Object.keys(el).some((k) => k.startsWith("__reactProps"));
  });
  await page.getByLabel("Correo electrónico").fill(cuenta.email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  const signIn = page.waitForResponse((res) => res.url().endsWith("/api/auth/sign-in/email"));
  await page.getByRole("button", { name: "Entrar" }).click();
  expect((await signIn).status()).toBe(200);
  await page.waitForURL(/\/agentes/, { timeout: 90_000 });
}

/** Abre una sección de /agentes y espera a que su encabezado esté visible (la primera carga compila la ruta). */
async function abrirSeccion(page: Page, seccion: "agentes" | "flujos" | "herramientas", encabezado: string): Promise<void> {
  const ruta = seccion === "agentes" ? `${LIVE}/agentes` : `${LIVE}/agentes?seccion=${seccion}`;
  await page.goto(ruta);
  await expect(page.getByRole("heading", { name: encabezado, exact: true })).toBeVisible({ timeout: 90_000 });
}

/** Nombre accesible de cada botón y enlace visible: ninguno puede quedar vacío. */
async function nombresAccesibles(locator: Locator): Promise<string[]> {
  const nombres: string[] = [];
  const total = await locator.count();
  for (let i = 0; i < total; i += 1) {
    const control = locator.nth(i);
    if (!(await control.isVisible())) continue;
    nombres.push(((await control.textContent()) ?? "").trim() || (await control.getAttribute("aria-label")) || "");
  }
  return nombres;
}

test.describe("/agentes en navegador", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(240_000);

  test.beforeAll(async () => {
    cuenta = await crearCuenta();
  });

  test.afterAll(async () => {
    if (cuenta) await borrarCuenta(cuenta);
  });

  test("lista de agentes, flujos y herramientas se renderiza", async ({ page }, testInfo) => {
    await iniciarSesion(page);

    await abrirSeccion(page, "agentes", "Agentes publicados");
    await expect(page.getByRole("navigation", { name: "Secciones de agentes" }).getByRole("link")).toHaveCount(3);
    await expect(page.getByRole("table", { name: "Agentes de la organización" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "demo_recepcionista", exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: "demo_redactor", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("agentes-lista.png"), fullPage: true });

    await abrirSeccion(page, "flujos", "Flujos");
    await expect(page.getByRole("table", { name: "Flujos de la organización" })).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: FLUJO })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("agentes-flujos.png"), fullPage: true });

    await abrirSeccion(page, "herramientas", "Fuentes de herramientas");
    // La base de desarrollo puede no tener fuentes: en ese caso se muestra el estado vacío.
    await expect(
      page.getByText("No hay fuentes de herramientas registradas.").or(page.getByRole("table").first()),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("agentes-herramientas.png"), fullPage: true });
  });

  test("activar y desactivar un flujo cambia el estado visible", async ({ page }, testInfo) => {
    await iniciarSesion(page);
    await abrirSeccion(page, "flujos", "Flujos");

    const fila = page.getByRole("row").filter({ hasText: FLUJO });
    await expect(page.getByTestId("flujo-activo")).toHaveText("Ningún flujo activo: responde el pipeline E9.");
    await expect(fila.getByText("Inactivo", { exact: true })).toBeVisible();

    try {
      await fila.getByRole("button", { name: /^Activar/ }).click();
      await expect(page.getByTestId("flujo-activo")).toHaveText(`Flujo activo: ${FLUJO}.`, { timeout: 60_000 });
      await expect(fila.getByText("Activo", { exact: true })).toBeVisible();
      await expect(fila.getByRole("button", { name: /^Desactivar/ })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath("agentes-flujo-activo.png"), fullPage: true });
    } finally {
      // Siempre se desactiva, aunque falle una comprobación intermedia.
      const desactivar = fila.getByRole("button", { name: /^Desactivar/ });
      if (await desactivar.isVisible()) {
        await desactivar.click();
      }
    }

    await expect(page.getByTestId("flujo-activo")).toHaveText("Ningún flujo activo: responde el pipeline E9.", { timeout: 60_000 });
    await expect(fila.getByText("Inactivo", { exact: true })).toBeVisible();
    await expect(fila.getByRole("button", { name: /^Activar/ })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("agentes-flujo-desactivado.png"), fullPage: true });
  });

  test("la página no muestra valores de secretos ni cadenas de conexión", async ({ page }) => {
    await iniciarSesion(page);
    const cadenaBase = new URL(PG_URL!);
    const claveBase = decodeURIComponent(cadenaBase.password);
    const prohibidos = [
      /postgres(ql)?:\/\//i,
      /ENCRYPTION_MASTER_KEY|AUTH_SECRET|DATABASE_URL|INNGEST_SIGNING_KEY|ABLY_SECRET/,
      new RegExp(CLAVE_MAESTRA_PRUEBA.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    ];
    if (claveBase.length >= 4) prohibidos.push(new RegExp(claveBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    for (const [seccion, encabezado] of [
      ["agentes", "Agentes publicados"],
      ["flujos", "Flujos"],
      ["herramientas", "Fuentes de herramientas"],
    ] as const) {
      await abrirSeccion(page, seccion, encabezado);
      const html = await page.content();
      for (const patron of prohibidos) {
        expect(html, `sección ${seccion}: no debe contener ${patron}`).not.toMatch(patron);
      }
    }

    // Detalle de un agente: muestra la configuración publicada, que no debe llevar secretos ni cadenas.
    await page.goto(`${LIVE}/agentes?seccion=agentes&agente=demo_redactor`);
    await expect(page.getByRole("link", { name: "Volver a la lista de agentes" })).toBeVisible({ timeout: 90_000 });
    const htmlDetalle = await page.content();
    for (const patron of prohibidos) {
      expect(htmlDetalle, `detalle de agente: no debe contener ${patron}`).not.toMatch(patron);
    }
  });

  test("accesibilidad: controles con nombre, orden de tabulación y botones deshabilitados con texto", async ({ page }, testInfo) => {
    await iniciarSesion(page);

    // 1. Todo botón y enlace visible tiene nombre accesible, en cada sección.
    for (const [seccion, encabezado] of [
      ["agentes", "Agentes publicados"],
      ["flujos", "Flujos"],
      ["herramientas", "Fuentes de herramientas"],
    ] as const) {
      await abrirSeccion(page, seccion, encabezado);
      const controles = [...(await nombresAccesibles(page.getByRole("button"))), ...(await nombresAccesibles(page.getByRole("link")))];
      expect(controles.length, `sección ${seccion}: debe haber controles`).toBeGreaterThan(0);
      expect(controles.filter((n) => n === ""), `sección ${seccion}: controles sin nombre`).toHaveLength(0);
    }

    // 2. Orden de tabulación: las pestañas van en orden y, desde "Flujos", el siguiente foco es el botón de la fila.
    await abrirSeccion(page, "agentes", "Agentes publicados");
    const nav = page.getByRole("navigation", { name: "Secciones de agentes" });
    await nav.getByRole("link", { name: "Agentes", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(nav.getByRole("link", { name: "Flujos", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(nav.getByRole("link", { name: "Herramientas", exact: true })).toBeFocused();

    // Tras la última pestaña (Herramientas) el foco pasa al contenido: el botón de la fila del flujo.
    await abrirSeccion(page, "flujos", "Flujos");
    await page.getByRole("navigation", { name: "Secciones de agentes" }).getByRole("link", { name: "Herramientas", exact: true }).focus();
    await page.keyboard.press("Tab");
    const siguiente = page.getByRole("row").filter({ hasText: FLUJO }).getByRole("button");
    await expect(siguiente).toBeFocused();
    await expect(siguiente).toHaveText("Activar");

    // 3. Activar con teclado (Enter) cambia el estado; se desactiva al terminar.
    await page.keyboard.press("Enter");
    try {
      await expect(page.getByTestId("flujo-activo")).toHaveText(`Flujo activo: ${FLUJO}.`, { timeout: 60_000 });
    } finally {
      const desactivar = page.getByRole("row").filter({ hasText: FLUJO }).getByRole("button", { name: /^Desactivar/ });
      if (await desactivar.isVisible()) await desactivar.click();
      await expect(page.getByTestId("flujo-activo")).toHaveText("Ningún flujo activo: responde el pipeline E9.", { timeout: 60_000 });
    }

    // 4. Botones deshabilitados: deben tener nombre y, si están descritos, el texto descriptivo debe ser visible.
    //    En la base de desarrollo no hay herramientas de escritura, así que la fila deshabilitada no existe aquí.
    for (const [seccion, encabezado] of [
      ["flujos", "Flujos"],
      ["herramientas", "Fuentes de herramientas"],
    ] as const) {
      await abrirSeccion(page, seccion, encabezado);
      const deshabilitados = page.locator("button:disabled");
      const total = await deshabilitados.count();
      for (let i = 0; i < total; i += 1) {
        const boton = deshabilitados.nth(i);
        const describidoPor = await boton.getAttribute("aria-describedby");
        if (describidoPor) {
          await expect(page.locator(`[id="${describidoPor}"]`)).toBeVisible();
        }
      }
      testInfo.annotations.push({ type: "info", description: `${seccion}: ${total} botones deshabilitados comprobados` });
    }
    await page.screenshot({ path: testInfo.outputPath("agentes-accesibilidad.png"), fullPage: true });
  });
});
