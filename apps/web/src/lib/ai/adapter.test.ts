import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { LLMPort } from "@agency/core";
import { DEFAULT_AI_SETTINGS, EMPTY_AI_MODELS, type AiConnection, type AiSettings } from "@/app/ajustes/ia/profiles";
import { resolveAiAdapter } from "./adapter";
import { fakeProvider } from "./fake-provider";

/*
 * Selección del adaptador de IA (lib/ai/adapter.ts). Con `fetch` simulado: ninguna prueba abre red.
 * La clave de prueba no es real y debe aparecer solo en la cabecera que recibe el proveedor simulado.
 */

const SECRET = "sk-or-v1-clave-de-prueba-NO-REAL-0001";
const CONNECTION: AiConnection = {
  id: "openrouter",
  name: "OpenRouter",
  preset: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  secretName: "ai.openrouter.api_key",
  createdAt: "2026-12-15T00:00:00.000Z",
};
const FULL_MODELS = { analyzer: "vendor/alpha", generator: "vendor/alpha", validator: "vendor/beta" };

function settings(patch: Partial<AiSettings>): AiSettings {
  return { ...DEFAULT_AI_SETTINGS, models: { ...EMPTY_AI_MODELS }, ...patch };
}

const fallback = { generateStructured: async () => ({ ok: false as const, error: { code: "SIMULADO", message: "simulador" } }) } as unknown as LLMPort;

describe("resolveAiAdapter", () => {
  it("sin conexión elegida usa el simulador y lo dice", async () => {
    const choice = await resolveAiAdapter({ settings: settings({}), connections: [CONNECTION], readKey: async () => SECRET, fetch: fakeProvider().fetch, fallback });
    expect(choice.llm).toBe(fallback);
    expect(choice.status).toEqual({ mode: "simulado", reason: expect.stringContaining("No hay conexión") });
  });

  it("conexión elegida que ya no existe usa el simulador", async () => {
    const choice = await resolveAiAdapter({
      settings: settings({ connectionId: "gone", models: FULL_MODELS }),
      connections: [CONNECTION],
      readKey: async () => SECRET,
      fetch: fakeProvider().fetch,
      fallback,
    });
    expect(choice.llm).toBe(fallback);
    expect(choice.status.mode).toBe("simulado");
  });

  it("falta un modelo de etapa: simulado y el motivo nombra la etapa", async () => {
    const choice = await resolveAiAdapter({
      settings: settings({ connectionId: "openrouter", models: { ...FULL_MODELS, generator: null } }),
      connections: [CONNECTION],
      readKey: async () => SECRET,
      fetch: fakeProvider().fetch,
      fallback,
    });
    expect(choice.llm).toBe(fallback);
    expect(choice.status).toEqual({ mode: "simulado", reason: expect.stringContaining("redactar") });
  });

  it("clave no legible: simulado, sin reenviar el texto del error de cifrado", async () => {
    const choice = await resolveAiAdapter({
      settings: settings({ connectionId: "openrouter", models: FULL_MODELS }),
      connections: [CONNECTION],
      readKey: async () => {
        throw new Error(`fallo de descifrado con ${SECRET}`);
      },
      fetch: fakeProvider().fetch,
      fallback,
    });
    expect(choice.status.mode).toBe("simulado");
    expect(JSON.stringify(choice.status)).not.toContain(SECRET);
  });

  it("conexión completa: adaptador real con el modelo de cada etapa y la clave solo en la cabecera", async () => {
    const choice = await resolveAiAdapter({
      settings: settings({ connectionId: "openrouter", models: FULL_MODELS }),
      connections: [CONNECTION],
      readKey: async () => SECRET,
      fetch: fakeProvider().fetch,
      fallback,
    });
    expect(choice.status).toMatchObject({ mode: "real", connectionName: "OpenRouter", models: FULL_MODELS });
    expect(choice.llm).not.toBe(fallback);
    // El estado que ve la UI no contiene la clave.
    expect(JSON.stringify(choice.status)).not.toContain(SECRET);

    const schema = z.object({ answer: z.string() });
    const provided = {
      choices: [{ message: { tool_calls: [{ function: { name: "emitir_resultado", arguments: JSON.stringify({ result: { answer: "hola" } }) } }] } }],
    };
    const again = fakeProvider({ chatBody: provided });
    const real = await resolveAiAdapter({
      settings: settings({ connectionId: "openrouter", models: FULL_MODELS }),
      connections: [CONNECTION],
      readKey: async () => SECRET,
      fetch: again.fetch,
      fallback,
    });
    const result = await real.llm.generateStructured({ role: "validator", schema, messages: [{ role: "user", content: "x" }] });
    expect(result).toEqual({ ok: true, value: { answer: "hola" } });
    const chat = again.calls.find((c) => c.url.endsWith("/chat/completions"));
    expect(chat?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(chat?.authorization).toBe(`Bearer ${SECRET}`);
    expect((chat?.body as { model: string }).model).toBe("vendor/beta");
  });
});
