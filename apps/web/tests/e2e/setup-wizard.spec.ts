import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { openPostgres, schema, type DbClient } from "@agency/db";
import { authSchema } from "@agency/db/auth-schema";
import { E2E_SERVERS, E2E_SETUP_DB_NAME, withDatabaseName } from "./helpers";
import { PG_URL } from "./pg-helpers";

/*
 * E13 · asistente /setup de principio a fin, acceso del propietario, pantalla de canales y ajustes de
 * IA, sobre Postgres real (servidor setupPg, base E2E_SETUP_DB_NAME recreada al empezar). Las sondas de
 * secretos son el doble de prueba (SECRET_PROBE_DOUBLE=1): ninguna llamada llega a Meta ni a Anthropic.
 * Los valores de prueba no son reales. Requiere DATABASE_URL; sin ella se salta.
 *
 * Las pruebas van en serie: cada una depende del estado que dejó la anterior.
 */

test.skip(!PG_URL, "requiere DATABASE_URL (Postgres 17 local, pnpm db:up)");
test.describe.configure({ mode: "serial" });
test.setTimeout(180_000);

const BASE = E2E_SERVERS.setupPg;
const TOKEN = "token-de-prueba-e13-no-real-0123456789";
const OWNER = { name: "Titular de prueba", email: "titular.e13@example.com", password: "contraseña-e13-larga-prueba" };
const OPERATOR = { name: "Operadora de prueba", email: "operadora.e13@example.com", password: "contraseña-operadora-e13" };
const AI_KEY_OK = "sk-ant-prueba-valida-e13-0000000000";
const AI_KEY_BAD = "sk-ant-rechazar-e13-0000000000";
const TOKEN_OK = "EAAG-prueba-valida-e13-0000000000";
const TOKEN_BAD = "EAAG-rechazar-e13-0000000000";
const TOKEN_ROTATED = "EAAG-rotada-e13-0000000000";
const APP_SECRET = "app-secret-prueba-e13";
const VERIFY = "verify-prueba-e13";
const PHONE = "123456789012345";
const ALL_PLAINTEXT = [TOKEN, AI_KEY_OK, AI_KEY_BAD, TOKEN_OK, TOKEN_BAD, TOKEN_ROTATED, APP_SECRET, VERIFY];

/** Cliente a la base de la instalación E2E (o a la de administración si `name` no se pasa). */
async function withDb<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
  if (!PG_URL) throw new Error("falta DATABASE_URL");
  const client = openPostgres(withDatabaseName(PG_URL, E2E_SETUP_DB_NAME), { max: 2 });
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

/** Recrea la base de la instalación desde cero (la aplicación la migra en la primera petición). */
async function recreateDatabase(): Promise<void> {
  if (!PG_URL) throw new Error("falta DATABASE_URL");
  const admin = openPostgres(PG_URL, { max: 1 });
  try {
    await admin.db.execute(`drop database if exists "${E2E_SETUP_DB_NAME}" with (force)`);
    await admin.db.execute(`create database "${E2E_SETUP_DB_NAME}"`);
  } finally {
    await admin.close();
  }
}

/** Ningún valor en claro en las tablas que guardan secretos ni en la auditoría. */
async function expectNoPlaintextInDb(values: string[]): Promise<void> {
  await withDb(async (client) => {
    const secretRows = await client.db.select().from(schema.secrets);
    const auditRows = await client.db.select().from(schema.auditLog);
    const healthRows = await client.db.select().from(schema.channelHealthEvents);
    const dump = JSON.stringify({ secretRows, auditRows, healthRows });
    for (const value of values) expect(dump).not.toContain(value);
  });
}

function formNamed(page: Page, name: string) {
  return page.getByRole("form", { name, exact: true });
}

async function loginAs(page: Page, email: string, password: string): Promise<void> {
  await page.goto(`${BASE}/acceso`);
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  const signIn = page.waitForResponse((res) => res.url().endsWith("/api/auth/sign-in/email"));
  await page.getByRole("button", { name: "Entrar" }).click();
  expect((await signIn).status()).toBe(200);
}

test.describe("E13 · instalación completa desde la UI", () => {
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    await recreateDatabase();
    context = await browser.newContext();
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await context?.close();
  });

  test("sin token, /setup solo pide el token", async () => {
    await page.goto(`${BASE}/setup`);
    await expect(page.getByRole("form", { name: "Token de instalación" })).toBeVisible();
    await expect(page.getByRole("form", { name: "Propietario de la instancia" })).toHaveCount(0);
  });

  test("cuatro tokens incorrectos y uno correcto; el sexto intento del minuto se rechaza", async ({ browser }) => {
    const tokenForm = formNamed(page, "Token de instalación");
    const input = tokenForm.getByLabel("Token de instalación (SETUP_TOKEN)");
    // Cada envío espera su respuesta y el reinicio del formulario antes del siguiente (React limpia
    // el formulario al terminar la acción; escribir antes de eso pierde el valor).
    const submit = async (value: string) => {
      await input.fill(value);
      const response = page.waitForResponse((res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/setup");
      await tokenForm.getByRole("button", { name: "Continuar" }).click();
      await response;
    };
    for (let i = 0; i < 4; i++) {
      await submit(`incorrecto-${i}-0123456789`);
      await expect(tokenForm.getByRole("alert")).toHaveText("Token incorrecto.");
      await expect(input).toHaveValue("");
    }
    await submit(TOKEN);
    await expect(page.getByRole("form", { name: "Propietario de la instancia" })).toBeVisible();

    // Sexto intento en el mismo minuto, en un navegador sin cookie de autorización.
    const other = await browser.newContext();
    try {
      const fresh = await other.newPage();
      await fresh.goto(`${BASE}/setup`);
      await fresh.getByLabel("Token de instalación (SETUP_TOKEN)").fill(TOKEN);
      await fresh.getByRole("button", { name: "Continuar" }).click();
      await expect(fresh.getByRole("form", { name: "Token de instalación", exact: true }).getByRole("alert")).toHaveText(
        "Demasiados intentos. Espera un minuto y vuelve a probar.",
      );
    } finally {
      await other.close();
    }
  });

  test("paso 3: validación de la contraseña y alta del propietario", async () => {
    const owner = formNamed(page, "Propietario de la instancia");
    await owner.getByLabel("Nombre").fill(OWNER.name);
    await owner.getByLabel("Correo electrónico").fill(OWNER.email);
    await owner.getByLabel("Contraseña (mínimo 12 caracteres)").fill("corta");
    // Sin validación nativa para poder comprobar el mensaje del servidor.
    await owner.evaluate((el: HTMLFormElement) => el.setAttribute("novalidate", ""));
    await owner.getByRole("button", { name: "Crear propietario" }).click();
    await expect(owner.getByRole("alert").first()).toHaveText("La contraseña tiene al menos 12 caracteres.");

    await owner.getByLabel("Contraseña (mínimo 12 caracteres)").fill(OWNER.password);
    await owner.getByRole("button", { name: "Crear propietario" }).click();
    await expect(page.getByRole("form", { name: "Datos de la instancia" })).toBeVisible();

    await withDb(async (client) => {
      const [installation] = await client.db.select().from(schema.installation);
      expect(installation?.status).toBe("owner_created");
      const users = await client.db.select().from(authSchema.user);
      expect(users.map((u) => u.email)).toEqual([OWNER.email]);
      const [membership] = await client.db.select().from(schema.memberships);
      expect(membership?.role).toBe("owner");
    });
  });

  test("paso 4: datos de la instancia", async () => {
    const form = formNamed(page, "Datos de la instancia");
    await form.getByLabel("Nombre de la instancia").fill("Instancia de prueba E13");
    await form.getByLabel("Nombre de la agencia").fill("Agencia de prueba");
    await form.getByLabel("Zona horaria (IANA, p. ej. Europe/Madrid)").fill("Zona/Inventada");
    await form.evaluate((el: HTMLFormElement) => el.setAttribute("novalidate", ""));
    await form.getByRole("button", { name: "Guardar datos" }).click();
    await expect(form.getByRole("alert").first()).toHaveText("Zona horaria no válida.");

    await form.getByLabel("Zona horaria (IANA, p. ej. Europe/Madrid)").fill("Europe/Madrid");
    await form.getByRole("button", { name: "Guardar datos" }).click();
    await expect(page.getByRole("heading", { name: "5 · Secretos de nivel 1" })).toBeVisible();
  });

  test("paso 5: cada secreto se prueba antes de guardarse y el valor no aparece en la página", async () => {
    const ai = formNamed(page, "Clave de la API de Anthropic");
    await ai.getByLabel("Valor").fill(AI_KEY_BAD);
    await ai.getByRole("button", { name: "Probar", exact: true }).click();
    await expect(ai.getByRole("alert")).toHaveText("Rechazado por el doble de prueba.");

    await ai.getByLabel("Valor").fill(AI_KEY_OK);
    await ai.getByRole("button", { name: "Probar", exact: true }).click();
    await expect(ai.getByRole("status")).toContainText("Doble de prueba: aceptado");
    await expect(ai.getByText("Pendiente")).toBeVisible();

    await ai.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(ai.getByRole("status")).toContainText("Guardado con huella");
    await expect(ai.getByText(/Configurado \(huella/)).toBeVisible();

    const token = formNamed(page, "Token de acceso de WhatsApp Cloud API");
    await token.getByLabel("Valor").fill(TOKEN_OK);
    await token.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(token.getByRole("status")).toContainText("Guardado con huella");

    // Los demás secretos se omiten: quedan pendientes y se pueden añadir después en /canales.
    await expect(formNamed(page, "App Secret de la aplicación de Meta").getByText("Pendiente")).toBeVisible();

    const html = await page.content();
    expect(html).not.toContain(AI_KEY_OK);
    expect(html).not.toContain(TOKEN_OK);
    await expectNoPlaintextInDb([AI_KEY_OK, TOKEN_OK]);
  });

  test("paso 7: cierre; la instalación queda completada y /setup responde 404", async () => {
    await page.getByRole("button", { name: "Finalizar instalación" }).click();
    await expect(page.getByRole("heading", { name: "Instalación completada" })).toBeVisible();
    await expect(page.getByText("SETUP_TOKEN")).toBeVisible();

    const res = await context.request.get(`${BASE}/setup`);
    expect(res.status()).toBe(404);
    await withDb(async (client) => {
      const [installation] = await client.db.select().from(schema.installation);
      expect(installation?.status).toBe("completed");
      expect(installation?.completedAt).not.toBeNull();
    });
  });
});

test.describe("E13 · administración tras la instalación", () => {
  test("sin sesión, /canales y /ajustes/ia redirigen a /acceso", async ({ browser }) => {
    const anon = await browser.newContext();
    try {
      const p = await anon.newPage();
      await p.goto(`${BASE}/canales`);
      await expect(p).toHaveURL(/\/acceso\?next=%2Fcanales|\/acceso\?next=\/canales/);
      await p.goto(`${BASE}/ajustes/ia`);
      await expect(p).toHaveURL(/\/acceso/);
    } finally {
      await anon.close();
    }
  });

  test("el propietario da de alta el canal cloud-api: credenciales probadas y cifradas", async ({ browser }) => {
    const owner = await browser.newContext();
    try {
      const p = await owner.newPage();
      await loginAs(p, OWNER.email, OWNER.password);
      await p.goto(`${BASE}/canales`);
      await expect(p.getByRole("heading", { name: "Canales" })).toBeVisible();
      const alta = formNamed(p, "Alta de canal WhatsApp Cloud API");
      await expect(alta).toBeVisible();

      await alta.getByLabel("Nombre del canal").fill("Línea principal e13");
      await alta.getByLabel("Identificador de número").fill(PHONE);
      await alta.getByLabel("Token de acceso").fill(TOKEN_BAD);
      await alta.getByLabel("App Secret").fill(APP_SECRET);
      await alta.getByLabel("Verify token").fill(VERIFY);
      await alta.getByRole("button", { name: "Probar y dar de alta" }).click();
      await expect(alta.getByRole("alert").first()).toHaveText("Rechazado por el doble de prueba.");

      // Tras un error el formulario se limpia (React); se vuelven a escribir las tres credenciales.
      await alta.getByLabel("Nombre del canal").fill("Línea principal e13");
      await alta.getByLabel("Identificador de número").fill(PHONE);
      await alta.getByLabel("Token de acceso").fill(TOKEN_OK);
      await alta.getByLabel("App Secret").fill(APP_SECRET);
      await alta.getByLabel("Verify token").fill(VERIFY);
      await alta.getByRole("button", { name: "Probar y dar de alta" }).click();
      const card = p.getByTestId("channel-card");
      await expect(card).toHaveAttribute("data-status", "active");
      await expect(card).toContainText(PHONE);

      await expect(p.getByTestId("baileys-pending")).toContainText("Canal local pendiente");
      const html = await p.content();
      expect(html).not.toContain(TOKEN_OK);
      await expectNoPlaintextInDb(ALL_PLAINTEXT);
    } finally {
      await owner.close();
    }
  });

  test("rotación: un token rechazado queda en la salud; uno válido reemplaza al anterior", async ({ browser }) => {
    const owner = await browser.newContext();
    try {
      const p = await owner.newPage();
      await loginAs(p, OWNER.email, OWNER.password);
      await p.goto(`${BASE}/canales`);
      const rotate = formNamed(p, "Token de acceso de WhatsApp Cloud API");
      await rotate.getByLabel("Valor").fill(TOKEN_BAD);
      await rotate.getByRole("button", { name: "Guardar", exact: true }).click();
      await expect(rotate.getByRole("alert")).toHaveText("Rechazado por el doble de prueba.");
      await p.goto(`${BASE}/canales`);
      await expect(p.getByTestId("channel-events")).toContainText("credential_rejected");

      const rotate2 = formNamed(p, "Token de acceso de WhatsApp Cloud API");
      await rotate2.getByLabel("Valor").fill(TOKEN_ROTATED);
      await rotate2.getByRole("button", { name: "Guardar", exact: true }).click();
      await expect(rotate2.getByRole("status")).toContainText("Guardado con huella");
      await p.goto(`${BASE}/canales`);
      await expect(p.getByTestId("channel-events")).toContainText("credential_rotated");
      expect(await p.content()).not.toContain(TOKEN_ROTATED);

      await withDb(async (client) => {
        const rows = await client.db.select().from(schema.secrets);
        const access = rows.filter((r) => r.name === "channel.cloud_api.access_token");
        // Asistente (1), alta de canal (2) y rotación (3): cada versión revocada queda en la tabla.
        expect(access).toHaveLength(3);
        expect(access.filter((r) => r.revokedAt === null)).toHaveLength(1);
      });
      await expectNoPlaintextInDb(ALL_PLAINTEXT);
    } finally {
      await owner.close();
    }
  });

  test("comprobación de salud del canal", async ({ browser }) => {
    const owner = await browser.newContext();
    try {
      const p = await owner.newPage();
      await loginAs(p, OWNER.email, OWNER.password);
      await p.goto(`${BASE}/canales`);
      await p.getByRole("button", { name: "Comprobar ahora" }).click();
      await expect(p.getByRole("form", { name: "Comprobar salud del canal" }).getByRole("status")).toContainText("Canal comprobado");
      await expect(p.getByTestId("channel-events")).toContainText("health_check");
    } finally {
      await owner.close();
    }
  });

  test("ajustes de IA: clave configurada, perfil y presupuesto", async ({ browser }) => {
    const owner = await browser.newContext();
    try {
      const p = await owner.newPage();
      await loginAs(p, OWNER.email, OWNER.password);
      await p.goto(`${BASE}/ajustes/ia`);
      await expect(formNamed(p, "Clave de la API de Anthropic").getByText(/Configurado \(huella/)).toBeVisible();

      const settings = formNamed(p, "Ajustes de IA");
      await settings.evaluate((el: HTMLFormElement) => el.setAttribute("novalidate", ""));
      await settings.getByLabel("Perfil de modelo").selectOption("economico");
      await settings.getByLabel("Presupuesto diario (USD)").fill("7.5");
      await settings.getByRole("button", { name: "Guardar ajustes" }).click();
      await expect(settings.getByRole("status")).toHaveText("Ajustes guardados.");
      await expect(p.getByTestId("ai-profile-current")).toContainText("Económico");

      await settings.getByLabel("Presupuesto diario (USD)").fill("0.1");
      await settings.getByRole("button", { name: "Guardar ajustes" }).click();
      await expect(settings.getByRole("alert").first()).toHaveText("El presupuesto mínimo es 0,50 USD.");
    } finally {
      await owner.close();
    }
  });

  test("un operador ve la bandeja, pero no administra canales ni IA", async ({ browser }) => {
    // Alta directa de un operador (rol agent) en la misma organización, como haría el titular.
    const ownerRow = await withDb(async (client) => {
      const [row] = await client.db.select().from(schema.memberships);
      return row!;
    });
    await withDb(async (client) => {
      const userId = randomUUID();
      await client.db.insert(authSchema.user).values({ id: userId, name: OPERATOR.name, email: OPERATOR.email });
      await client.db.insert(authSchema.account).values({
        id: randomUUID(),
        accountId: userId,
        providerId: "credential",
        userId,
        password: await hashPassword(OPERATOR.password),
      });
      await client.db.insert(schema.memberships).values({ organizationId: ownerRow.organizationId, userId, role: "agent", status: "active" });
    });

    const op = await browser.newContext();
    try {
      const p = await op.newPage();
      await loginAs(p, OPERATOR.email, OPERATOR.password);
      await p.goto(`${BASE}/canales`);
      await expect(p.getByRole("alert").filter({ hasText: "No tienes permiso para administrar canales." })).toBeVisible();
      await p.goto(`${BASE}/ajustes/ia`);
      await expect(p.getByRole("alert").filter({ hasText: "No tienes permiso para cambiar los ajustes de IA." })).toBeVisible();
    } finally {
      await op.close();
    }
  });
});
