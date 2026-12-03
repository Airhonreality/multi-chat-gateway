import { expect, test } from "@playwright/test";
import { E2E_SERVERS } from "./helpers";

/* Historial (docs/08 §13.1, §13.2): contratos HTTP de las rutas nuevas en el servidor base (mock).
   En mock no hay gateway ni almacenamiento cableado, así que se verifica:
   - gateway sin firma → rechazo (401 en live; 503 en mock, que no tiene gateway);
   - sesión de mock (admin) sin puertos de historial → 501 HISTORY_NOT_WIRED;
   - medios: clave mal formada → 404; sin secreto de firma → 503 (falla cerrada), nunca 200.
   La pantalla de historial (/canales) solo existe con DATA_MODE=live; su lógica se prueba en
   src/lib/history/*.test.ts. */

const BASE = E2E_SERVERS.base;
const ORG = "0b8f3a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const SHA = "a".repeat(64);
const KEY = `media/${ORG}/${SHA}`;

test.describe("historial: rutas de gateway", () => {
  for (const path of [
    "/api/gateway/media/plan",
    "/api/gateway/media/complete",
    "/api/gateway/history/progress",
    "/api/gateway/events",
  ]) {
    test(`${path} exige firma HMAC del gateway`, async ({ request }) => {
      const response = await request.post(`${BASE}${path}`, {
        data: {},
        headers: { "content-type": "application/json" },
      });
      // En mock las rutas de gateway de historial responden 503 antes de autenticar (solo existen con
      // el contenedor en vivo). Cualquiera de los dos códigos es un rechazo: nunca debe haber 2xx.
      expect([401, 503]).toContain(response.status());
    });
  }
});

test.describe("historial: rutas de sesión", () => {
  test("estado sin puertos de historial responde 501 con código estable", async ({ request }) => {
    const response = await request.get(`${BASE}/api/history/status`);
    expect(response.status()).toBe(501);
    const body = await response.json();
    expect(body.error.code).toBe("HISTORY_NOT_WIRED");
  });

  test("estado con channelId mal formado responde 400 o 501, nunca 200", async ({ request }) => {
    const response = await request.get(`${BASE}/api/history/status?channelId=no-uuid`);
    expect([400, 501]).toContain(response.status());
  });

  test("control: acción fuera de la lista no se acepta como éxito", async ({ request }) => {
    const response = await request.post(`${BASE}/api/history/control`, {
      data: { action: "borrar_todo" },
      headers: { "content-type": "application/json" },
    });
    expect(response.status()).not.toBe(200);
  });
});

test.describe("historial: medios", () => {
  test("clave con forma incorrecta responde 404 sin tocar el almacenamiento", async ({ request }) => {
    const response = await request.get(`${BASE}/api/media/media/otra-cosa/bytes`, { maxRedirects: 0 });
    expect(response.status()).toBe(404);
  });

  test("clave válida sin puertos de historial no redirige a ningún archivo", async ({ request }) => {
    const response = await request.get(`${BASE}/api/media/${KEY}`, { maxRedirects: 0 });
    expect(response.status()).toBe(501);
    expect(response.headers()["location"]).toBeUndefined();
  });

  test("subida local sin secreto de firma falla cerrada (503)", async ({ request }) => {
    const response = await request.put(`${BASE}/api/media-local/${KEY}?exp=9999999999&sig=${"0".repeat(64)}`, {
      data: Buffer.alloc(0),
    });
    expect(response.status()).toBe(503);
  });

  test("lectura local sin firma no entrega bytes", async ({ request }) => {
    const response = await request.get(`${BASE}/api/media-local/${KEY}`);
    expect([403, 503]).toContain(response.status());
  });
});
