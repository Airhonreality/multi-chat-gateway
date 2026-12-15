import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  OpenAICompatibleLLM,
  extractToolArguments,
  listModels,
  parseModelList,
  perMTok,
  probeModel,
  type FetchInit,
  type FetchLike,
} from "../src";

/* Pruebas con `fetch` simulado. Ninguna llamada llega a la red. La clave es ficticia. */

const KEY = "sk-or-clave-ficticia-000000";
const BASE = "https://openrouter.ai/api/v1";
const SCHEMA = z.object({ intent: z.enum(["greeting", "other"]), requiresHuman: z.boolean() });

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function recorder(respond: (url: string, init: FetchInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: FetchInit; body: Record<string, unknown> | null }> = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init, body: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : null });
    return respond(url, init);
  };
  return { fetch, calls };
}

const toolReply = (args: unknown) =>
  jsonResponse(200, {
    choices: [{ message: { tool_calls: [{ type: "function", function: { name: "emitir_resultado", arguments: JSON.stringify(args) } }] } }],
  });

const llm = (fetch: FetchLike) =>
  new OpenAICompatibleLLM({
    config: { baseUrl: BASE, apiKey: KEY, models: { analyzer: "openai/gpt-x", generator: "openai/gpt-y" }, timeoutMs: 1000, maxTokens: 256 },
    fetch,
  });

describe("OpenAICompatibleLLM.generateStructured", () => {
  it("envía la herramienta forzada, la clave en cabecera y el modelo del rol", async () => {
    const rec = recorder(() => toolReply({ result: { intent: "greeting", requiresHuman: false } }));
    const out = await llm(rec.fetch).generateStructured({
      role: "analyzer",
      schema: SCHEMA,
      messages: [
        { role: "system", content: "Eres un clasificador." },
        { role: "user", content: "hola" },
      ],
    });
    expect(out).toEqual({ ok: true, value: { intent: "greeting", requiresHuman: false } });
    const [call] = rec.calls;
    expect(call?.url).toBe(`${BASE}/chat/completions`);
    expect(call?.init.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(call?.body?.model).toBe("openai/gpt-x");
    expect(call?.body?.tool_choice).toEqual({ type: "function", function: { name: "emitir_resultado" } });
    expect(call?.body?.messages).toEqual([
      { role: "system", content: "Eres un clasificador." },
      { role: "user", content: "hola" },
    ]);
  });

  it("falla con LLM_ROLE si el rol no tiene modelo", async () => {
    const rec = recorder(() => toolReply({}));
    const out = await llm(rec.fetch).generateStructured({ role: "judge", schema: SCHEMA, messages: [] });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe("LLM_ROLE");
    expect(rec.calls).toHaveLength(0);
  });

  it("mapea 401 a LLM_AUTH sin incluir la clave en el mensaje", async () => {
    const rec = recorder(() => jsonResponse(401, { error: { message: "Invalid API key", code: 401 } }));
    const out = await llm(rec.fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.code).toBe("LLM_AUTH");
      expect(out.error.message).not.toContain(KEY);
    }
  });

  it("mapea 404 a LLM_MODEL_NOT_FOUND y 429 a LLM_RATE_LIMIT", async () => {
    const r404 = recorder(() => jsonResponse(404, { error: { message: "No model" } }));
    const a = await llm(r404.fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(a.ok === false && a.error.code).toBe("LLM_MODEL_NOT_FOUND");
    const r429 = recorder(() => jsonResponse(429, {}));
    const b = await llm(r429.fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(b.ok === false && b.error.code).toBe("LLM_RATE_LIMIT");
  });

  it("devuelve LLM_TIMEOUT si el proveedor tarda más que el plazo", async () => {
    const rec = recorder(
      (_u, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const adapter = new OpenAICompatibleLLM({
      config: { baseUrl: BASE, apiKey: KEY, models: { analyzer: "m" }, timeoutMs: 20, maxTokens: 16 },
      fetch: rec.fetch,
    });
    const out = await adapter.generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(out.ok === false && out.error.code).toBe("LLM_TIMEOUT");
  });

  it("devuelve LLM_NO_STRUCTURED_OUTPUT si no hay llamada a la herramienta", async () => {
    const rec = recorder(() => jsonResponse(200, { choices: [{ message: { content: "texto libre" } }] }));
    const out = await llm(rec.fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(out.ok === false && out.error.code).toBe("LLM_NO_STRUCTURED_OUTPUT");
  });

  it("devuelve LLM_SCHEMA si los argumentos no cumplen el esquema", async () => {
    const rec = recorder(() => toolReply({ result: { intent: "inventado", requiresHuman: "no" } }));
    const out = await llm(rec.fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(out.ok === false && out.error.code).toBe("LLM_SCHEMA");
  });

  it("devuelve LLM_BAD_RESPONSE si los argumentos no son JSON", async () => {
    const rec = recorder(() =>
      jsonResponse(200, { choices: [{ message: { tool_calls: [{ function: { name: "emitir_resultado", arguments: "{no json" } }] } }] }),
    );
    const out = await llm(rec.fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(out.ok === false && out.error.code).toBe("LLM_BAD_RESPONSE");
  });
});

describe("listModels (formato OpenRouter)", () => {
  const sample = {
    data: [
      { id: "z/beta", name: "Beta", context_length: 8000, pricing: { prompt: "0.0000015", completion: "0.000006" }, supported_parameters: ["tools", "temperature"] },
      { id: "a/alpha", context_length: null, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["temperature"] },
      { name: "sin id" },
      { id: "b/gamma", pricing: { prompt: "no-numero" } },
    ],
  };

  it("lee modelos, precios por millón y soporte de herramientas; descarta entradas sin id", () => {
    const models = parseModelList(sample);
    expect(models.map((m) => m.id)).toEqual(["a/alpha", "b/gamma", "z/beta"]);
    const beta = models.find((m) => m.id === "z/beta");
    expect(beta).toMatchObject({ name: "Beta", contextLength: 8000, supportsTools: true });
    expect(beta?.inputUsdPerMTok).toBeCloseTo(1.5, 6);
    expect(beta?.outputUsdPerMTok).toBeCloseTo(6, 6);
    const alpha = models.find((m) => m.id === "a/alpha");
    expect(alpha).toMatchObject({ name: "a/alpha", contextLength: null, supportsTools: false, inputUsdPerMTok: 0 });
    expect(models.find((m) => m.id === "b/gamma")?.inputUsdPerMTok).toBeNull();
  });

  it("consulta /models sin clave cuando no se pasa y devuelve la lista", async () => {
    const rec = recorder(() => jsonResponse(200, sample));
    const out = await listModels({ baseUrl: BASE, timeoutMs: 1000, fetch: rec.fetch });
    expect(out.ok).toBe(true);
    expect(rec.calls[0]?.url).toBe(`${BASE}/models`);
    expect(rec.calls[0]?.init.headers.authorization).toBeUndefined();
  });

  it("devuelve LLM_NO_MODELS si la respuesta no tiene modelos reconocibles", async () => {
    const rec = recorder(() => jsonResponse(200, { data: [] }));
    const out = await listModels({ baseUrl: BASE, timeoutMs: 1000, fetch: rec.fetch });
    expect(out.ok === false && out.error.code).toBe("LLM_NO_MODELS");
  });

  it("devuelve LLM_NETWORK si no hay conexión", async () => {
    const fetch: FetchLike = async () => {
      throw new TypeError("fetch failed");
    };
    const out = await listModels({ baseUrl: BASE, timeoutMs: 1000, fetch });
    expect(out.ok === false && out.error.code).toBe("LLM_NETWORK");
  });
});

describe("probeModel", () => {
  it("hace una llamada de 1 token con la clave; 401 indica clave rechazada", async () => {
    const ok = recorder(() => jsonResponse(200, { choices: [{ message: { content: "pong" } }] }));
    const good = await probeModel({ baseUrl: BASE, apiKey: KEY, model: "openai/gpt-x", timeoutMs: 1000, fetch: ok.fetch });
    expect(good.ok).toBe(true);
    expect(ok.calls[0]?.body).toMatchObject({ model: "openai/gpt-x", max_tokens: 1 });

    const bad = recorder(() => jsonResponse(401, { error: { message: "bad key" } }));
    const denied = await probeModel({ baseUrl: BASE, apiKey: KEY, model: "m", timeoutMs: 1000, fetch: bad.fetch });
    expect(denied.ok === false && denied.error.code).toBe("LLM_AUTH");
  });
});

describe("helpers", () => {
  it("perMTok rechaza negativos, vacíos y NaN", () => {
    expect(perMTok("0.000002")).toBeCloseTo(2, 6);
    expect(perMTok(-1)).toBeNull();
    expect(perMTok("")).toBeNull();
    expect(perMTok("abc")).toBeNull();
    expect(perMTok(undefined)).toBeNull();
  });

  it("extractToolArguments ignora llamadas a otras herramientas", () => {
    const payload = { choices: [{ message: { tool_calls: [{ function: { name: "otra", arguments: "{}" } }] } }] };
    expect(extractToolArguments(payload)).toBeNull();
    expect(extractToolArguments(null)).toBeNull();
  });
});
