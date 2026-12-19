import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { openPostgres, organizations, memberships } from "@agency/db";
import { authSchema } from "@agency/db/auth-schema";
import { E2E_SERVERS } from "./helpers";
import { PG_URL, marcarInstalacionCompletada } from "./pg-helpers";

/*
 * Plan maestro de usabilidad, paquete WS-G (M-12, CG-19).
 * Con una organización existente, /acceso no ofrece "Crea una cuenta": el registro no aplica.
 * Usa el backend real (servidor livePg, Postgres). Siembra el mismo usuario, cuenta, organización y
 * membresía que examen-login.spec.ts (LOG-02). Depende de WS-D (login-form.tsx, enlace de registro).
 * Hoy el enlace se muestra siempre, así que el test falla hasta que WS-D lo corrija.
 */
const LIVE = E2E_SERVERS.livePg;

test.describe("M-12 · /acceso con organización existente", () => {
  test.beforeAll(async () => {
    // Instalación completada: sin ella /acceso redirige a /registro (primer uso). Ver pg-helpers.
    if (PG_URL) await marcarInstalacionCompletada(PG_URL);
  });

  test.beforeEach(() => {
    test.skip(!PG_URL, "requiere DATABASE_URL (Postgres local)");
  });

  test("no muestra el enlace Crea una cuenta", async ({ page }) => {
    const userId = randomUUID();
    const client = openPostgres(PG_URL!, { max: 1 });
    try {
      await client.db.insert(authSchema.user).values({
        id: userId,
        name: "Persona M-12",
        email: `m12-${userId.slice(0, 8)}@example.com`,
      });
      await client.db.insert(authSchema.account).values({
        id: randomUUID(),
        accountId: userId,
        providerId: "credential",
        userId,
        password: await hashPassword("clave-m12-no-usada"),
      });
      const [org] = await client.db
        .insert(organizations)
        .values({ name: `Organización M-12 ${userId.slice(0, 8)}`, timezone: "Europe/Madrid" })
        .returning({ id: organizations.id });
      await client.db.insert(memberships).values({ organizationId: org!.id, userId, role: "owner", status: "active" });
    } finally {
      await client.close();
    }

    await page.goto(`${LIVE}/acceso`);
    await expect(page.getByRole("button", { name: "Entrar", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Crea una cuenta", exact: true })).toHaveCount(0);
  });
});
