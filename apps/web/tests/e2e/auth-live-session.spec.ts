import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { openPostgres, organizations, memberships } from "@agency/db";
import { authSchema } from "@agency/db/auth-schema";
import { E2E_SERVERS } from "./helpers";
import { PG_URL, marcarInstalacionCompletada } from "./pg-helpers";

/* E12 · sesión real de Better Auth sobre Postgres (DATA_MODE=live, servidor livePg).
   Crea un usuario con membresía directamente en la base, inicia sesión por el formulario de /acceso
   y comprueba la sesión y la guarda de rutas. Requiere DATABASE_URL; sin ella se salta. */

test.skip(!PG_URL, "requiere DATABASE_URL (Postgres 17 local, pnpm db:up)");

const LIVE = E2E_SERVERS.livePg;
const PASSWORD = "contraseña-de-prueba-e12-live";

interface Account {
  email: string;
  organizationId: string;
}

/**
 * Alta directa de usuario, credencial y membresía activa de rol owner (-> admin).
 * No migra: el servidor livePg migra la base al arrancar (su readiness check llama a /api/inbox).
 * Migrar aquí en paralelo entre workers choca con la migración del servidor (pg_type duplicado).
 */
async function createAccount(): Promise<Account> {
  if (!PG_URL) throw new Error("falta DATABASE_URL");
  const client = openPostgres(PG_URL, { max: 1 });
  try {
    const userId = randomUUID();
    const email = `persona-${userId.slice(0, 8)}@example.com`;
    await client.db.insert(authSchema.user).values({ id: userId, name: "Persona de prueba", email });
    await client.db.insert(authSchema.account).values({
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: await hashPassword(PASSWORD),
    });
    const [org] = await client.db
      .insert(organizations)
      .values({ name: `Organización e2e ${userId.slice(0, 8)}`, timezone: "Europe/Madrid" })
      .returning({ id: organizations.id });
    await client.db.insert(memberships).values({ organizationId: org!.id, userId, role: "owner", status: "active" });
    return { email, organizationId: org!.id };
  } finally {
    await client.close();
  }
}

test.describe("E12 · sesión live de Better Auth", () => {
  test.beforeAll(async () => {
    // Instalación completada: sin ella /acceso redirige a /registro (primer uso). Ver pg-helpers.
    if (PG_URL) await marcarInstalacionCompletada(PG_URL);
  });

  test("sin sesión, /inbox redirige a /acceso", async ({ page }) => {
    await page.goto(`${LIVE}/inbox`);
    await expect(page).toHaveURL(/\/acceso\?next=%2Finbox|\/acceso\?next=\/inbox/);
    await expect(page.getByRole("form", { name: "Acceso" })).toBeVisible();
  });

  test("contraseña incorrecta: no hay sesión y el formulario lo dice", async ({ page }) => {
    const acc = await createAccount();
    await page.goto(`${LIVE}/acceso`);
    await page.getByLabel("Correo electrónico").fill(acc.email);
    await page.getByLabel("Contraseña").fill("contraseña-equivocada-e12");
    await page.getByRole("button", { name: "Entrar" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Correo o contraseña no válidos." })).toBeVisible();
    const cookies = await page.context().cookies();
    expect(cookies.some((c) => c.name.includes("session_token"))).toBe(false);
  });

  test("alta, inicio de sesión por el formulario y lectura de la sesión de aplicación", async ({ page }) => {
    const acc = await createAccount();
    await page.goto(`${LIVE}/acceso`);
    await page.getByLabel("Correo electrónico").fill(acc.email);
    await page.getByLabel("Contraseña").fill(PASSWORD);
    const signIn = page.waitForResponse((res) => res.url().endsWith("/api/auth/sign-in/email"));
    await page.getByRole("button", { name: "Entrar" }).click();
    expect((await signIn).status()).toBe(200);

    const cookies = await page.context().cookies();
    expect(cookies.some((c) => c.name.includes("session_token"))).toBe(true);

    // La sesión resuelve la organización de la membresía: la ruta protegida responde 200 (no 401).
    const search = await page.request.get(`${LIVE}/api/crm/search?q=prueba`);
    expect(search.status()).toBe(200);
  });

  test("con sesión, /inbox carga la bandeja de la organización de la membresía desde Postgres", async ({ page }) => {
    const acc = await createAccount();
    await page.goto(`${LIVE}/acceso`);
    await page.getByLabel("Correo electrónico").fill(acc.email);
    await page.getByLabel("Contraseña").fill(PASSWORD);
    const signIn = page.waitForResponse((res) => res.url().endsWith("/api/auth/sign-in/email"));
    await page.getByRole("button", { name: "Entrar" }).click();
    expect((await signIn).status()).toBe(200);
    await page.goto(`${LIVE}/inbox`);
    await expect(page).toHaveURL(/\/inbox$/);
    // Organización nueva y vacía: la bandeja carga (no redirige ni falla) y muestra el estado vacío.
    await expect(page.getByText("No hay conversaciones.", { exact: true })).toBeVisible();
  });
});
