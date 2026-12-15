import { describe, expect, it } from "vitest";
import { AI_KEY_SECRET_NAMES, SECRET_DEFINITIONS, SECRET_NAMES, isSecretName } from "./catalog";

/*
 * Catálogo cerrado de secretos. Los nombres nuevos de IA son exactamente uno por preset; cualquier
 * otro nombre (un id propio, una variante de mayúsculas, un sufijo) se rechaza.
 */

describe("catálogo de secretos", () => {
  it("acepta los nombres de clave de DeepSeek, OpenAI y el proveedor personalizado", () => {
    expect(isSecretName("ai.deepseek.api_key")).toBe(true);
    expect(isSecretName("ai.openai.api_key")).toBe(true);
    expect(isSecretName("ai.personalizado.api_key")).toBe(true);
  });

  it("sigue aceptando los nombres anteriores", () => {
    expect(isSecretName("ai.openrouter.api_key")).toBe(true);
    expect(isSecretName("ai.anthropic.api_key")).toBe(true);
    expect(isSecretName("channel.cloud_api.access_token")).toBe(true);
  });

  it("rechaza nombres fuera de la lista: ids propios, variantes y sufijos", () => {
    const fuera = [
      "ai.openrouter2.api_key",
      "ai.local.api_key",
      "ai.DeepSeek.api_key",
      "ai.deepseek.api_key.extra",
      "ai.deepseek.api_key ",
      "ai.deepseek",
      "",
      "ai.12345678-1234-1234-1234-123456789012.api_key",
    ];
    for (const nombre of fuera) expect(isSecretName(nombre), nombre).toBe(false);
  });

  it("rechaza valores que no son texto", () => {
    expect(isSecretName(undefined)).toBe(false);
    expect(isSecretName(42)).toBe(false);
    expect(isSecretName(["ai.deepseek.api_key"])).toBe(false);
  });

  it("cada nombre tiene su definición con etiqueta en español y límite de longitud", () => {
    for (const nombre of SECRET_NAMES) {
      const def = SECRET_DEFINITIONS[nombre];
      expect(def.name).toBe(nombre);
      expect(def.label.length).toBeGreaterThan(0);
      expect(def.maxLength).toBeGreaterThan(0);
    }
  });

  it("las claves de IA del catálogo son ai.<preset>.api_key y todas están en la lista", () => {
    expect([...AI_KEY_SECRET_NAMES].sort()).toEqual([
      "ai.deepseek.api_key",
      "ai.openai.api_key",
      "ai.openrouter.api_key",
      "ai.personalizado.api_key",
    ]);
    for (const nombre of AI_KEY_SECRET_NAMES) expect(SECRET_NAMES).toContain(nombre);
  });
});
