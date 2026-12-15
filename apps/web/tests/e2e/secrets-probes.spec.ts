import { expect, test } from "@playwright/test";
import { createSecretProbes, probeDoubleEnabled, type FetchLike } from "../../src/lib/secrets/probes";
import { SECRET_NAMES } from "../../src/lib/secrets/catalog";

/*
 * E13 · pruebas "probar" de secretos sin red: el fetch es un doble. Comprueban qué se llama, cómo se
 * interpretan las respuestas del proveedor y que ningún mensaje contiene el valor probado.
 */

const SECRET_VALUE = "valor-probado-e13-no-real-ZZ9";

function fakeFetch(status: number | "throw") {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fn: FetchLike = async (url, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers });
    if (status === "throw") throw new Error(`fallo de red con ${SECRET_VALUE}`);
    return new Response("{}", { status });
  };
  return { fn, calls };
}

test.describe("E13 · sondas de secretos (sin red)", () => {
  test("token de Cloud API: consulta el número con el token en Authorization; 200 acepta", async () => {
    const f = fakeFetch(200);
    const probes = createSecretProbes({ fetch: f.fn });
    const result = await probes.check({
      name: "channel.cloud_api.access_token",
      value: SECRET_VALUE,
      channelExternalId: PHONE,
    });
    expect(result.ok).toBe(true);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toContain("graph.facebook.com");
    expect(f.calls[0]!.url).toContain(PHONE);
    expect(f.calls[0]!.headers.authorization).toBe(`Bearer ${SECRET_VALUE}`);
  });

  test("token de Cloud API sin número: consulta el usuario del token", async () => {
    const f = fakeFetch(200);
    await createSecretProbes({ fetch: f.fn }).check({ name: "channel.cloud_api.access_token", value: SECRET_VALUE });
    expect(f.calls[0]!.url).toMatch(/\/me\?/);
  });

  test("401 y 403 de Meta: rechazado, sin el valor en el mensaje", async () => {
    for (const status of [401, 403]) {
      const probes = createSecretProbes({ fetch: fakeFetch(status).fn });
      const result = await probes.check({ name: "channel.cloud_api.access_token", value: SECRET_VALUE, channelExternalId: PHONE });
      expect(result).toEqual({ ok: false, reason: "Meta rechazó el token." });
    }
  });

  test("clave de Anthropic: GET de modelos con x-api-key; 401 rechazada; 500 no verificada", async () => {
    const ok = fakeFetch(200);
    const accepted = await createSecretProbes({ fetch: ok.fn }).check({ name: "ai.anthropic.api_key", value: `sk-ant-${SECRET_VALUE}-0000` });
    expect(accepted.ok).toBe(true);
    expect(ok.calls[0]!.url).toBe("https://api.anthropic.com/v1/models?limit=1");
    expect(ok.calls[0]!.headers["x-api-key"]).toBe(`sk-ant-${SECRET_VALUE}-0000`);

    const rejected = await createSecretProbes({ fetch: fakeFetch(401).fn }).check({ name: "ai.anthropic.api_key", value: `sk-ant-${SECRET_VALUE}-0000` });
    expect(rejected).toEqual({ ok: false, reason: "Anthropic rechazó la clave." });

    const down = await createSecretProbes({ fetch: fakeFetch(500).fn }).check({ name: "ai.anthropic.api_key", value: `sk-ant-${SECRET_VALUE}-0000` });
    expect(down).toEqual({ ok: false, reason: "Anthropic no pudo comprobar la clave (HTTP 500)." });
  });

  test("error de red: mensaje genérico, sin el valor (ni el que lleva el error interno)", async () => {
    const result = await createSecretProbes({ fetch: fakeFetch("throw").fn }).check({
      name: "ai.anthropic.api_key",
      value: `sk-ant-${SECRET_VALUE}-0000`,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("No se pudo contactar con el proveedor. Inténtalo de nuevo.");
      expect(result.reason).not.toContain(SECRET_VALUE);
    }
  });

  test("app secret y verify token: solo formato, sin llamadas", async () => {
    const f = fakeFetch(200);
    const probes = createSecretProbes({ fetch: f.fn });
    expect((await probes.check({ name: "channel.cloud_api.app_secret", value: "abcdef123456" })).ok).toBe(true);
    expect((await probes.check({ name: "channel.cloud_api.verify_token", value: "con espacios no" })).ok).toBe(false);
    expect((await probes.check({ name: "channel.cloud_api.verify_token", value: "corto" })).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });

  test("formato: vacío y demasiado largo se rechazan antes de cualquier llamada", async () => {
    const f = fakeFetch(200);
    const probes = createSecretProbes({ fetch: f.fn });
    expect((await probes.check({ name: "ai.anthropic.api_key", value: "" })).ok).toBe(false);
    expect((await probes.check({ name: "ai.anthropic.api_key", value: "x".repeat(300) })).ok).toBe(false);
    expect((await probes.check({ name: "ai.anthropic.api_key", value: "clave con espacios y mas de veinte" })).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });

  test("el doble de prueba acepta, rechaza los valores con 'rechazar' y nunca llama a la red", async () => {
    const f = fakeFetch(200);
    const probes = createSecretProbes({ fetch: f.fn, double: true });
    expect(probes.doubled).toBe(true);
    expect((await probes.check({ name: "ai.anthropic.api_key", value: `sk-ant-${SECRET_VALUE}-0000` })).ok).toBe(true);
    const bad = await probes.check({ name: "ai.anthropic.api_key", value: "sk-ant-rechazar-0000000000000" });
    expect(bad).toEqual({ ok: false, reason: "Rechazado por el doble de prueba." });
    expect(f.calls).toHaveLength(0);
  });

  test("el doble solo se activa fuera de producción con SECRET_PROBE_DOUBLE=1", () => {
    expect(probeDoubleEnabled({ NODE_ENV: "development", SECRET_PROBE_DOUBLE: "1" })).toBe(true);
    expect(probeDoubleEnabled({ NODE_ENV: "test", SECRET_PROBE_DOUBLE: "1" })).toBe(true);
    expect(probeDoubleEnabled({ NODE_ENV: "production", SECRET_PROBE_DOUBLE: "1" })).toBe(false);
    expect(probeDoubleEnabled({ NODE_ENV: "development" })).toBe(false);
    expect(probeDoubleEnabled({ NODE_ENV: "development", SECRET_PROBE_DOUBLE: "true" })).toBe(false);
  });

  test("catálogo: ocho secretos de nivel 1 con límite de longitud", () => {
    expect(SECRET_NAMES).toHaveLength(8);
    expect(SECRET_NAMES).toContain("ai.anthropic.api_key");
    expect(SECRET_NAMES).toContain("ai.deepseek.api_key");
  });
});

const PHONE = "123456789012345";
