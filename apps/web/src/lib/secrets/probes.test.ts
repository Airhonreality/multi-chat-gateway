import { describe, expect, it } from "vitest";
import { fakeProvider } from "../ai/fake-provider";
import { createSecretProbes, type FetchLike } from "./probes";

/*
 * Sondas de las claves de IA del catálogo. Sin red: el `fetch` es el proveedor simulado. Ninguna
 * respuesta ni ningún mensaje de error puede contener el valor probado.
 */

const CLAVE = "sk-ficticia-probe-NO-REAL-0301";

/** El proveedor simulado usa el tipo de fetch de llm-provider; la sonda usa el de RequestInit. Mismo objeto. */
function simulado(provider: { fetch: unknown }): FetchLike {
  return provider.fetch as FetchLike;
}
const DEEPSEEK = "https://api.deepseek.com";
const OPENAI = "https://api.openai.com/v1";

describe("sondas de claves de IA", () => {
  it("deepseek: llama a su URL base con la clave y devuelve el modelo de prueba", async () => {
    const provider = fakeProvider();
    const probes = createSecretProbes({ fetch: simulado(provider) });
    const r = await probes.check({ name: "ai.deepseek.api_key", value: CLAVE });
    expect(r).toEqual({ ok: true, detail: "DeepSeek aceptó la clave. Modelo de prueba: vendor/alpha." });
    expect(provider.calls.map((c) => c.url)).toEqual([`${DEEPSEEK}/models`, `${DEEPSEEK}/chat/completions`]);
    expect(provider.calls.every((c) => c.authorization === `Bearer ${CLAVE}`)).toBe(true);
    expect(JSON.stringify(r)).not.toContain(CLAVE);
  });

  it("openai: usa la URL base del preset OpenAI", async () => {
    const provider = fakeProvider();
    const r = await createSecretProbes({ fetch: simulado(provider) }).check({ name: "ai.openai.api_key", value: CLAVE });
    expect(r.ok).toBe(true);
    expect(provider.calls[0]?.url).toBe(`${OPENAI}/models`);
  });

  it("con modelo de prueba elegido por el llamador no lista modelos", async () => {
    const provider = fakeProvider();
    const r = await createSecretProbes({ fetch: simulado(provider) }).check({ name: "ai.deepseek.api_key", value: CLAVE, testModel: "vendor/beta" });
    expect(r).toEqual({ ok: true, detail: "DeepSeek aceptó la clave. Modelo de prueba: vendor/beta." });
    expect(provider.calls).toHaveLength(1);
  });

  it("rechazo del proveedor: texto fijo, sin la clave ni el texto del proveedor", async () => {
    const provider = fakeProvider({ chatStatus: 401, chatBody: { error: { message: `bad key ${CLAVE}` } } });
    const r = await createSecretProbes({ fetch: simulado(provider) }).check({ name: "ai.openai.api_key", value: CLAVE, testModel: "vendor/alpha" });
    expect(r).toEqual({ ok: false, reason: "El proveedor rechazó la clave." });
    expect(JSON.stringify(r)).not.toContain(CLAVE);
  });

  it("fallo de red con la clave en el mensaje: el resultado no la contiene", async () => {
    const provider = fakeProvider({ networkError: new Error(`fallo con ${CLAVE}`) });
    const r = await createSecretProbes({ fetch: simulado(provider) }).check({ name: "ai.deepseek.api_key", value: CLAVE });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(CLAVE);
  });

  it("personalizado sin URL base: solo formato, no llama a nadie", async () => {
    const provider = fakeProvider();
    const r = await createSecretProbes({ fetch: simulado(provider) }).check({ name: "ai.personalizado.api_key", value: CLAVE });
    expect(r.ok).toBe(true);
    expect(r.ok && r.detail).toContain("no se llamó a ningún proveedor");
    expect(provider.calls).toHaveLength(0);
  });

  it("personalizado con URL base: llama a esa URL", async () => {
    const provider = fakeProvider();
    const r = await createSecretProbes({ fetch: simulado(provider) }).check({
      name: "ai.personalizado.api_key",
      value: CLAVE,
      baseUrl: "http://localhost:11434/v1/",
    });
    expect(r.ok).toBe(true);
    expect(r.ok && r.detail).toContain("Modelo de prueba: vendor/alpha");
    expect(provider.calls[0]?.url).toBe("http://localhost:11434/v1/models");
  });

  it("personalizado con URL base no segura: se rechaza sin llamar", async () => {
    const provider = fakeProvider();
    const r = await createSecretProbes({ fetch: simulado(provider) }).check({
      name: "ai.personalizado.api_key",
      value: CLAVE,
      baseUrl: "http://example.com/v1",
    });
    expect(r.ok).toBe(false);
    expect(provider.calls).toHaveLength(0);
  });

  it("formato: una clave corta o con espacios se rechaza sin llamar", async () => {
    const provider = fakeProvider();
    const probes = createSecretProbes({ fetch: simulado(provider) });
    expect((await probes.check({ name: "ai.deepseek.api_key", value: "corta" })).ok).toBe(false);
    expect((await probes.check({ name: "ai.openai.api_key", value: "sk con espacios ........" })).ok).toBe(false);
    expect(provider.calls).toHaveLength(0);
  });
});
