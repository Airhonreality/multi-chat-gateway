import { expect, test, type Page, type Route } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { openPostgres, organizations, memberships } from "@agency/db";
import { authSchema } from "@agency/db/auth-schema";
import { E2E_SERVERS } from "./helpers";
import { PG_URL, marcarInstalacionCompletada } from "./pg-helpers";

/* Examen QA (docs/qa/examen-qa.md, sección 3 · Login). Casos LOG-01 a LOG-16 y CRE-01.
   Los casos de interfaz responden a la petición de inicio de sesión con respuestas simuladas
   (page.route) sobre el servidor base: así cada código de error se fuerza sin depender del
   backend. LOG-02 y CRE-01 usan el backend real (Better Auth sobre Postgres, servidor livePg). */

const LIVE = E2E_SERVERS.livePg;

/** Alertas del usuario. Se excluye el anunciador de rutas de Next (role=alert, vacío y oculto visualmente). */
const ALERT = ':not(next-route-announcer) > [role="alert"]';
const SIGN_IN = "**/api/auth/sign-in/email";
const PASSWORD = "contraseña-examen-login-real";

const EMAIL = "persona@example.com";

/** Respuesta simulada de la ruta de Better Auth (mismo formato que describeSignInFailure espera). */
function fulfillJson(status: number, body: unknown) {
  return (route: Route) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function fillAndSubmit(page: Page, email: string, password: string) {
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
}

/** Todo `role=alert` tiene texto no vacío: el formulario nunca pinta un recuadro vacío (LOG-15). */
async function expectNoEmptyAlerts(page: Page) {
  const alerts = page.locator(ALERT);
  const count = await alerts.count();
  for (let i = 0; i < count; i++) {
    const text = (await alerts.nth(i).innerText()).trim();
    expect(text.length, `alerta ${i} vacía`).toBeGreaterThan(0);
  }
}

/** Abre /acceso y espera a que React hidrate el formulario. Antes, el envío sería nativo (GET con la contraseña en la URL). */
async function openAcceso(page: Page, url: string) {
  await page.goto(url);
  await page.waitForFunction(() => {
    const el = document.querySelector("#login-email");
    return !!el && Object.keys(el).some((k) => k.startsWith("__reactProps"));
  });
}

test.beforeAll(async () => {
  // Instalación completada: sin ella /acceso redirige a /registro (primer uso). Ver pg-helpers.
  if (PG_URL) await marcarInstalacionCompletada(PG_URL);
});

test.beforeEach(() => {
  // /acceso necesita base de datos: en mock hay sesión fija y redirige a /inbox.
  test.skip(!PG_URL, "requiere DATABASE_URL (Postgres local)");
});

test.describe("Examen · login: mensajes de error (LOG-01 a LOG-08)", () => {
  test("LOG-01 credenciales incorrectas: título y mensaje, correo conservado, contraseña borrada", async ({ page }) => {
    await page.route(SIGN_IN, fulfillJson(401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" }));
    await openAcceso(page, `${LIVE}/acceso`);
    await fillAndSubmit(page, EMAIL, "clave-incorrecta-1234");

    const alert = page.locator(ALERT);
    await expect(alert).toContainText("No se pudo entrar");
    await expect(alert).toContainText("Correo o contraseña no válidos.");
    await expect(page.getByLabel("Correo electrónico")).toHaveValue(EMAIL);
    await expect(page.getByLabel("Contraseña")).toHaveValue("");
    await expectNoEmptyAlerts(page);
  });

  test("LOG-02 correo inexistente y contraseña mal producen el mismo texto (backend real)", async ({ page }) => {
    test.skip(!PG_URL, "requiere DATABASE_URL (Postgres local)");
    const userId = randomUUID();
    const existing = `persona-${userId.slice(0, 8)}@example.com`;
    const client = openPostgres(PG_URL!, { max: 1 });
    try {
      await client.db.insert(authSchema.user).values({ id: userId, name: "Persona de examen", email: existing });
      await client.db.insert(authSchema.account).values({
        id: randomUUID(),
        accountId: userId,
        providerId: "credential",
        userId,
        password: await hashPassword(PASSWORD),
      });
      const [org] = await client.db
        .insert(organizations)
        .values({ name: `Examen login ${userId.slice(0, 8)}`, timezone: "Europe/Madrid" })
        .returning({ id: organizations.id });
      await client.db.insert(memberships).values({ organizationId: org!.id, userId, role: "owner", status: "active" });
    } finally {
      await client.close();
    }

    await openAcceso(page, `${LIVE}/acceso`);
    await fillAndSubmit(page, existing, "clave-equivocada-examen");
    const wrongPassword = (await page.locator(ALERT).innerText()).trim();
    expect(wrongPassword).toContain("Correo o contraseña no válidos.");

    await page.getByLabel("Correo electrónico").fill(`nadie-${userId.slice(0, 8)}@example.com`);
    await page.getByLabel("Contraseña").fill("clave-equivocada-examen");
    await page.getByRole("button", { name: "Entrar" }).click();
    await expect(page.locator(ALERT)).toContainText("Correo o contraseña no válidos.");
    const unknownEmail = (await page.locator(ALERT).innerText()).trim();
    expect(unknownEmail).toBe(wrongPassword);
  });

  test("LOG-03 demasiados intentos (429): título y texto", async ({ page }) => {
    await page.route(SIGN_IN, fulfillJson(429, { message: "Too many requests" }));
    await openAcceso(page, `${LIVE}/acceso`);
    await fillAndSubmit(page, EMAIL, PASSWORD);
    await expect(page.locator(ALERT)).toContainText("Demasiados intentos");
    await expect(page.locator(ALERT)).toContainText("Espera unos minutos");
    await expectNoEmptyAlerts(page);
  });

  test("LOG-04 cuenta bloqueada (403): título y texto", async ({ page }) => {
    await page.route(SIGN_IN, fulfillJson(403, { message: "Forbidden" }));
    await openAcceso(page, `${LIVE}/acceso`);
    await fillAndSubmit(page, EMAIL, PASSWORD);
    await expect(page.locator(ALERT)).toContainText("Cuenta bloqueada");
    await expect(page.locator(ALERT)).toContainText("Pide a un administrador");
  });

  test("LOG-05 sin conexión: título y texto, no un recuadro vacío", async ({ page }) => {
    await page.route(SIGN_IN, (route) => route.abort("failed"));
    await openAcceso(page, `${LIVE}/acceso`);
    await fillAndSubmit(page, EMAIL, PASSWORD);
    await expect(page.locator(ALERT)).toContainText("Sin conexión");
    await expect(page.locator(ALERT)).toContainText("No se pudo contactar con el servidor");
    await expectNoEmptyAlerts(page);
  });

  test("LOG-06 base de datos caída (503 reason=database): título, texto y código de soporte", async ({ page }) => {
    await page.route(SIGN_IN, fulfillJson(503, { error: { code: "AUTH_NOT_CONFIGURED", reason: "database" } }));
    await openAcceso(page, `${LIVE}/acceso`);
    await fillAndSubmit(page, EMAIL, PASSWORD);
    const alert = page.locator(ALERT);
    await expect(alert).toContainText("Base de datos no disponible");
    await expect(alert).toContainText("La base de datos no responde");
    await expect(alert).toContainText("Código del error: DATABASE_UNAVAILABLE");
  });

  test("LOG-07 configuración incompleta (503 reason=not_configured): título distinto", async ({ page }) => {
    await page.route(SIGN_IN, fulfillJson(503, { error: { code: "AUTH_NOT_CONFIGURED", reason: "not_configured" } }));
    await openAcceso(page, `${LIVE}/acceso`);
    await fillAndSubmit(page, EMAIL, PASSWORD);
    const alert = page.locator(ALERT);
    await expect(alert).toContainText("Acceso no disponible");
    await expect(alert).not.toContainText("Base de datos no disponible");
    await expect(alert).toContainText("Código del error: AUTH_NOT_CONFIGURED");
  });

  test("LOG-08 error 500 con detalle interno: código corto, sin stack ni SQL en la página", async ({ page }) => {
    await page.route(
      SIGN_IN,
      fulfillJson(500, {
        error: { code: "stack trace at /srv/app.js:10" },
        message: 'relation "user" does not exist at /srv/app.js:10 SELECT * FROM "user"',
      }),
    );
    await openAcceso(page, `${LIVE}/acceso`);
    await fillAndSubmit(page, EMAIL, PASSWORD);
    const alert = page.locator(ALERT);
    await expect(alert).toContainText("Error inesperado");
    await expect(alert).toContainText("Código del error: AUTH-500");
    const text = await alert.innerText();
    expect(text).not.toMatch(/stack|SELECT|relation|\/srv\//i);
  });
});

test.describe("Examen · login: avisos, foco y envío (LOG-09 a LOG-16)", () => {
  test("LOG-10 sesión caducada: aviso neutro con texto", async ({ page }) => {
    await openAcceso(page, `${LIVE}/acceso?motivo=caducada`);
    const notice = page.getByRole("status").filter({ hasText: "Sesión caducada" });
    await expect(notice).toContainText("Tu sesión ha caducado.");
  });

  test("LOG-11 foco en el primer error: correo si falta, contraseña tras un 401", async ({ page }) => {
    await page.route(SIGN_IN, fulfillJson(401, { code: "INVALID_EMAIL_OR_PASSWORD" }));
    await openAcceso(page, `${LIVE}/acceso`);
    await page.getByRole("button", { name: "Entrar" }).click();
    await expect(page.getByLabel("Correo electrónico")).toBeFocused();
    await expect(page.getByText("Escribe tu correo electrónico.")).toBeVisible();
    await expect(page.getByText("Escribe tu contraseña.")).toBeVisible();

    await page.getByLabel("Correo electrónico").fill(EMAIL);
    await page.getByLabel("Contraseña").fill("clave-mal-1234");
    await page.getByRole("button", { name: "Entrar" }).click();
    await expect(page.getByLabel("Contraseña")).toBeFocused();
  });

  test("LOG-12 tras un 401 el correo se conserva y la contraseña se vacía", async ({ page }) => {
    await page.route(SIGN_IN, fulfillJson(401, { code: "INVALID_EMAIL_OR_PASSWORD" }));
    await openAcceso(page, `${LIVE}/acceso`);
    await fillAndSubmit(page, EMAIL, "clave-mal-1234");
    await expect(page.locator(ALERT)).toBeVisible();
    await expect(page.getByLabel("Correo electrónico")).toHaveValue(EMAIL);
    await expect(page.getByLabel("Contraseña")).toHaveValue("");
  });

  test("LOG-13 doble clic: el botón pasa a \"Entrando…\" y solo sale una petición", async ({ page }) => {
    let requests = 0;
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(SIGN_IN, async (route) => {
      requests += 1;
      await held;
      await route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ code: "INVALID_EMAIL_OR_PASSWORD" }) });
    });
    await openAcceso(page, `${LIVE}/acceso`);
    await page.getByLabel("Correo electrónico").fill(EMAIL);
    await page.getByLabel("Contraseña").fill(PASSWORD);
    const submit = page.getByRole("button", { name: "Entrar" });
    await submit.dblclick();

    const pending = page.getByRole("button", { name: "Entrando…" });
    await expect(pending).toBeDisabled();
    await expect.poll(() => requests).toBe(1);
    // Pequeña espera para que una segunda petición indebida tendría tiempo de salir.
    await page.waitForTimeout(300);
    expect(requests).toBe(1);

    release?.();
    await expect(page.getByRole("button", { name: "Entrar" })).toBeEnabled();
  });

  test("LOG-14 atributos de autocompletado y tipo de campo", async ({ page }) => {
    await openAcceso(page, `${LIVE}/acceso`);
    await expect(page.getByLabel("Correo electrónico")).toHaveAttribute("autocomplete", "username");
    await expect(page.getByLabel("Correo electrónico")).toHaveAttribute("type", "email");
    await expect(page.getByLabel("Contraseña")).toHaveAttribute("autocomplete", "current-password");
    await expect(page.getByLabel("Contraseña")).toHaveAttribute("type", "password");
  });

  test("LOG-16 correo con formato inválido: mensaje enlazado al campo", async ({ page }) => {
    await openAcceso(page, `${LIVE}/acceso`);
    await page.getByLabel("Correo electrónico").fill("ana@");
    await page.getByLabel("Contraseña").fill("x");
    await page.getByRole("button", { name: "Entrar" }).click();
    const email = page.getByLabel("Correo electrónico");
    await expect(email).toHaveAttribute("aria-invalid", "true");
    const describedBy = await email.getAttribute("aria-describedby");
    expect(describedBy).toBe("login-email-error");
    await expect(page.locator(`#${describedBy}`)).toContainText("nombre@dominio.com");
  });
});

test.describe("Examen · CRE: sin usuario por defecto (backend real)", () => {
  test("CRE-01 las credenciales de ejemplo de la documentación antigua no dan acceso", async ({ page }) => {
    test.skip(!PG_URL, "requiere DATABASE_URL (Postgres local)");
    const res = await page.request.post(`${LIVE}/api/auth/sign-in/email`, {
      headers: { "content-type": "application/json" },
      data: { email: "admin@local", password: "admin12345678" },
    });
    expect(res.status()).toBe(401);
    const cookies = await page.context().cookies();
    expect(cookies.some((c) => c.name.includes("session_token"))).toBe(false);
  });
});
