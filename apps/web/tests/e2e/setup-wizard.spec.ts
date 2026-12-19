import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { openPostgres, schema, type DbClient } from "@agency/db";
import { authSchema } from "@agency/db/auth-schema";
import { E2E_SERVERS, E2E_SETUP_DB_NAME, withDatabaseName } from "./helpers";
import { PG_URL } from "./pg-helpers";

/*
 * E13 · primer uso desde la UI sobre Postgres real (servidor setupPg, base E2E_SETUP_DB_NAME recreada al
 * empezar). Ya no hay asistente en terminal ni paso de token: la primera organización y su usuario se crean
 * en /registro, y después se entra y se llega a /canales. Las claves de IA se prueban con el doble de
 * prueba (SECRET_PROBE_DOUBLE=1): ninguna llamada llega a Anthropic. Los valores de prueba no son reales.
 * Requiere DATABASE_URL; sin ella se salta.
 *
 * Las pruebas van en serie: cada una depende del estado que dejó la anterior.
 */

test.skip(!PG_URL, "requiere DATABASE_URL (Postgres 17 local, pnpm db:up)");
test.describe.configure({ mode: "serial" });
test.setTimeout(180_000);

const BASE = E2E_SERVERS.setupPg;
const ORG = "Agencia de prueba";
const OWNER = { name: "Titular de prueba", email: "titular.e13@example.com", password: "contraseña-e13-larga-prueba" };
const OPERATOR = { name: "Operadora de prueba", email: "operadora.e13@example.com", password: "contraseña-operadora-e13" };
const AI_KEY_OK = "sk-ant-prueba-valida-e13-0000000000";
const AI_KEY_BAD = "sk-ant-rechazar-e13-0000000000";

/** Cliente a la base de la instalación E2E. */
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

test.describe("E13 · primer uso: organización y primer usuario en el navegador", () => {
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

  test("sin organización, la raíz y /acceso llevan al formulario de primer uso", async () => {
    await page.goto(`${BASE}/`);
    await expect(page).toHaveURL(/\/registro$/);
    await page.goto(`${BASE}/acceso`);
    await expect(page).toHaveURL(/\/registro$/);
    await expect(formNamed(page, "Primer uso: organización y primer usuario")).toBeVisible();
    await withDb(async (client) => {
      const [installation] = await client.db.select().from(schema.installation);
      expect(installation?.status).toBe("pending");
    });
  });

  test("contraseña de menos de 12 caracteres: el servidor la rechaza y no crea nada", async () => {
    const form = formNamed(page, "Primer uso: organización y primer usuario");
    await form.getByLabel("Nombre de la organización").fill(ORG);
    await form.getByLabel("Tu nombre").fill(OWNER.name);
    await form.getByLabel("Correo electrónico").fill(OWNER.email);
    await form.getByLabel("Contraseña (mínimo 12 caracteres)").fill("corta");
    // Sin validación nativa para poder comprobar el mensaje del servidor.
    await form.evaluate((el: HTMLFormElement) => el.setAttribute("novalidate", ""));
    await form.getByRole("button", { name: "Crear organización y entrar" }).click();
    await expect(form.getByRole("alert")).toContainText("La contraseña debe tener al menos 12 caracteres.");
    await withDb(async (client) => {
      const [installation] = await client.db.select().from(schema.installation);
      expect(installation?.status).toBe("pending");
      expect(await client.db.select().from(authSchema.user)).toHaveLength(0);
    });
  });

  test("alta de la primera organización: entra con esa cuenta y llega a /canales", async () => {
    const form = formNamed(page, "Primer uso: organización y primer usuario");
    await form.getByLabel("Contraseña (mínimo 12 caracteres)").fill(OWNER.password);
    await form.getByRole("button", { name: "Crear organización y entrar" }).click();
    await expect(page).toHaveURL(/\/canales$/);
    await expect(page.getByRole("heading", { name: "Canales", exact: true })).toBeVisible();

    await withDb(async (client) => {
      const [installation] = await client.db.select().from(schema.installation);
      expect(installation?.status).toBe("completed");
      expect(installation?.completedAt).not.toBeNull();
      const orgs = await client.db.select().from(schema.organizations);
      expect(orgs.map((o) => o.name)).toEqual([ORG]);
      const users = await client.db.select().from(authSchema.user);
      expect(users.map((u) => u.email)).toEqual([OWNER.email]);
      const [membership] = await client.db.select().from(schema.memberships);
      expect(membership?.role).toBe("owner");
    });
  });

  test("con la organización creada, /registro se cierra y manda a /acceso con el aviso", async ({ browser }) => {
    const anon = await browser.newContext();
    try {
      const p = await anon.newPage();
      await p.goto(`${BASE}/registro`);
      await expect(p).toHaveURL(/\/acceso\?motivo=organizacion-existente$/);
      await expect(p.getByText("Ya hay una organización en esta instalación. Entra con tu correo.")).toBeVisible();
      await expect(p.getByRole("form", { name: "Primer uso: organización y primer usuario", exact: true })).toHaveCount(0);

      // La API tampoco crea nada: 409 y sin filas nuevas.
      const res = await anon.request.post(`${BASE}/api/auth/register`, {
        data: { organizationName: "Otra agencia", name: "Intruso", email: "intruso.e13@example.com", password: "clave-intruso-larga-1" },
      });
      expect(res.status()).toBe(409);
      await withDb(async (client) => {
        expect(await client.db.select().from(schema.organizations)).toHaveLength(1);
        expect(await client.db.select().from(authSchema.user)).toHaveLength(1);
      });
    } finally {
      await anon.close();
    }
  });

  test("/setup no vuelve a pedir el alta del propietario tras el primer uso", async ({ browser }) => {
    const anon = await browser.newContext();
    try {
      const p = await anon.newPage();
      await p.goto(`${BASE}/setup`);
      // Sigue detrás del token de instalación, pero ya no ofrece crear un propietario.
      await expect(p.getByRole("form", { name: "Código de instalación", exact: true })).toBeVisible();
      await expect(p.getByRole("form", { name: "Propietario de la organización" })).toHaveCount(0);
    } finally {
      await anon.close();
    }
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

  test("clave de IA en /ajustes/ia: se prueba antes de guardarse y el valor no aparece en la página", async ({ browser }) => {
    const owner = await browser.newContext();
    try {
      const p = await owner.newPage();
      await loginAs(p, OWNER.email, OWNER.password);
      await p.goto(`${BASE}/ajustes/ia`);
      const ai = formNamed(p, "Clave de la API de Anthropic");
      await ai.getByLabel("Valor").fill(AI_KEY_BAD);
      await ai.getByRole("button", { name: "Probar", exact: true }).click();
      await expect(ai.getByRole("alert")).toHaveText("Rechazado por el doble de prueba.");

      await ai.getByLabel("Valor").fill(AI_KEY_OK);
      await ai.getByRole("button", { name: "Probar", exact: true }).click();
      await expect(ai.getByRole("status")).toContainText("Doble de prueba: aceptado");
      await ai.getByRole("button", { name: "Guardar", exact: true }).click();
      await expect(ai.getByRole("status")).toContainText("Guardado con huella");
      await expect(ai.getByText(/Configurado \(huella/)).toBeVisible();

      expect(await p.content()).not.toContain(AI_KEY_OK);
      await expectNoPlaintextInDb([AI_KEY_OK]);
    } finally {
      await owner.close();
    }
  });

  test("WhatsApp Cloud API aparece como Próximamente y no ofrece formulario de alta", async ({ browser }) => {
    // Fase 0 (tarea 0.1 de docs/ux-review/plan-mejora-ux.md): la alta de Cloud API queda sustituida por
    // "Próximamente" hasta que se implemente; la prueba refleja el producto actual.
    const owner = await browser.newContext();
    try {
      const p = await owner.newPage();
      await loginAs(p, OWNER.email, OWNER.password);
      await p.goto(`${BASE}/canales`);
      await expect(p.getByRole("heading", { name: "Canales" })).toBeVisible();

      const cloud = p.locator("details").filter({ hasText: "WhatsApp Cloud API" }).first();
      await cloud.locator("summary").click();
      await expect(cloud.getByText("Próximamente", { exact: true })).toBeVisible();
      await expect(cloud.getByText("No hay ningún canal Cloud API configurado.")).toBeVisible();

      await expect(p.getByRole("form", { name: "Alta de canal WhatsApp Cloud API", exact: true })).toHaveCount(0);
      await expect(p.getByRole("button", { name: "Probar y dar de alta" })).toHaveCount(0);
      await expect(p.getByLabel("Token de acceso")).toHaveCount(0);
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
      await settings.getByRole("combobox", { name: "Perfil de modelo" }).click();
      await p.getByRole("option", { name: /^Económico:/ }).click();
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
      // NAV-03 (examen QA): sin permiso de administración, /canales redirige a la bandeja y no muestra datos de canales.
      await expect(p).toHaveURL(/\/inbox$/);
      await expect(p.getByRole("heading", { name: "Canales", exact: true })).toHaveCount(0);
      await p.goto(`${BASE}/ajustes/ia`);
      await expect(p.getByRole("alert").filter({ hasText: "No tienes permiso para cambiar los ajustes de IA." })).toBeVisible();
    } finally {
      await op.close();
    }
  });
});
