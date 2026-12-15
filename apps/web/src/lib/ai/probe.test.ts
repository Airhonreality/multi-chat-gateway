import { describe, expect, it } from "vitest";
import { createSecretProbes } from "@/lib/secrets/probes";
import { failureText, probeAccess } from "./probe";
import { fakeProvider } from "./fake-provider";

/*
 * Comprobación de claves de proveedor (lib/ai/probe.ts). Los mensajes de fallo son textos fijos por
 * código: ninguno debe contener la clave, aunque el proveedor la repita en su respuesta.
 */

const SECRET = "sk-or-v1-probe-NO-REAL-0002";
const BASE = "https://openrouter.ai/api/v1";

describe("probeAccess", () => {
  it("sin modelo de prueba usa el primero de la lista y hace la llamada mínima", async () => {
    const provider = fakeProvider();
    const result = await probeAccess({ baseUrl: BASE, apiKey: SECRET, timeoutMs: 1000, fetch: provider.fetch });
    expect(result).toEqual({ ok: true, model: "vendor/alpha" });
    expect(provider.calls.map((c) => c.url)).toEqual([`${BASE}/models`, `${BASE}/chat/completions`]);
  });

  it("con modelo de prueba no lista modelos", async () => {
    const provider = fakeProvider();
    const result = await probeAccess({ baseUrl: BASE, apiKey: SECRET, model: "vendor/beta", timeoutMs: 1000, fetch: provider.fetch });
    expect(result).toEqual({ ok: true, model: "vendor/beta" });
    expect(provider.calls).toHaveLength(1);
  });

  it("401 del proveedor: texto fijo, sin el texto del proveedor ni la clave", async () => {
    const provider = fakeProvider({
      chatStatus: 401,
      chatBody: { error: { message: `invalid api key ${SECRET}` } },
    });
    const result = await probeAccess({ baseUrl: BASE, apiKey: SECRET, model: "vendor/alpha", timeoutMs: 1000, fetch: provider.fetch });
    expect(result).toEqual({ ok: false, reason: "El proveedor rechazó la clave." });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it("fallo de red: texto genérico, sin el valor que lleva el error", async () => {
    const provider = fakeProvider({ networkError: new Error(`socket con ${SECRET}`) });
    const result = await probeAccess({ baseUrl: BASE, apiKey: SECRET, timeoutMs: 1000, fetch: provider.fetch });
    expect(result).toEqual({ ok: false, reason: "No se pudo contactar con el proveedor." });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it("lista vacía: no hay modelo de prueba y se indica", async () => {
    const provider = fakeProvider({ modelsBody: { data: [] } });
    const result = await probeAccess({ baseUrl: BASE, apiKey: SECRET, timeoutMs: 1000, fetch: provider.fetch });
    expect(result).toEqual({ ok: false, reason: failureText("LLM_NO_MODELS") });
  });
});

/** El doble de fetch es el mismo: `createSecretProbes` declara su propio tipo (RequestInit). */
type SecretsFetch = Parameters<typeof createSecretProbes>[0]["fetch"];

describe("sonda de secretos para ai.openrouter.api_key", () => {
  it("acepta la clave cuando el proveedor responde y el detalle no contiene la clave", async () => {
    const provider = fakeProvider();
    const probes = createSecretProbes({ fetch: provider.fetch as unknown as SecretsFetch });
    const result = await probes.check({ name: "ai.openrouter.api_key", value: SECRET });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(provider.calls[0]?.url).toBe(`${BASE}/models`);
  });

  it("rechaza el formato antes de llamar a nadie", async () => {
    const provider = fakeProvider();
    const result = await createSecretProbes({ fetch: provider.fetch as unknown as SecretsFetch }).check({ name: "ai.openrouter.api_key", value: "corta" });
    expect(result.ok).toBe(false);
    expect(provider.calls).toHaveLength(0);
  });
});
