import { expect, test } from "@playwright/test";
import { E2E_SERVERS } from "./helpers";

/* E12 · página /setup (solo lectura). Los servidores E2E corren con DATA_MODE=mock (base) y con
   DATA_MODE=live y valores ficticios (live). La página nunca debe mostrar valores de variables. */

test.describe("E12 · /setup en modo mock", () => {
  test("responde 200 con el asistente y la lista de pasos del titular", async ({ request }) => {
    const res = await request.get(`${E2E_SERVERS.base}/setup`);
    expect(res.status()).toBe(200);
    const body = await res.text();
    expect(body).toContain("Asistente de instalación");
    expect(body).toContain("Las claves y la conexión a la base de datos las prepara quien instaló la aplicación");
    expect(body).toContain('data-step="neon"');
    expect(body).toContain('data-step="ably"');
  });
});

test.describe("E12 · /setup en modo live con variables ficticias", () => {
  test("lista las variables no válidas por nombre y no muestra valores", async ({ request }) => {
    const res = await request.get(`${E2E_SERVERS.live}/setup`);
    expect(res.status()).toBe(200);
    const body = await res.text();
    // El servidor live tiene APP_URL en http y una clave maestra que no es base64 válido.
    expect(body).toMatch(/<li data-kind="invalid"><code>APP_URL<\/code>/);
    expect(body).toMatch(/<li data-kind="invalid"><code>ENCRYPTION_MASTER_KEY<\/code>/);
    expect(body).not.toContain("prueba-no-real");
  });
});
