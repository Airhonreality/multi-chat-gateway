import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AnalyzerOutput, GeneratorOutput } from "@agency/contracts";
import {
  AnthropicLLM,
  DEFAULT_MODELS,
  LlmConfigError,
  createAnthropicLLM,
  extractToolInput,
  jsonSchemaFor,
  loadAnthropicConfig,
  toApiMessages,
  type FetchInit,
  type FetchLike,
} from "../src";

/*
 * Pruebas con `fetch` simulado. Ninguna llamada llega a la red: el adaptador recibe el fetch por
 * inyección y estas pruebas le pasan uno propio.
 */

const KEY = "sk-test-clave-ficticia-0000";
const ENV = { ANTHROPIC_API_KEY: KEY };
const SCHEMA = z.object({ intent: z.enum(["greeting", "other"]), requiresHuman: z.boolean() });

interface Recorded {
  url: string;
  init: FetchInit;
  body: Record<string, unknown>;
}

function fakeFetch(respond: (r: Recorded) => Response | Promise<Response>): { fetch: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetch: FetchLike = async (url, init) => {
    const rec: Recorded = { url, init, body: JSON.parse(String(init.body)) as Record<string, unknown> };
    calls.push(rec);
    return respond(rec);
  };
  return { fetch, calls };
}

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const toolUse = (input: unknown) => ({
  content: [{ type: "tool_use", id: "t1", name: "emitir_resultado", input }],
  stop_reason: "tool_use",
  usage: { input_tokens: 10, output_tokens: 5 },
});

function llmWith(fetch: FetchLike, timeoutMs = 5_000) {
  return createAnthropicLLM({ ...ENV, AI_TIMEOUT_MS: String(timeoutMs) }, fetch);
}

describe("configuración: clave desde el entorno, sin valores en el código", () => {
  it("falla al arrancar sin clave, nombrando solo la variable", () => {
    expect(() => loadAnthropicConfig({})).toThrow(LlmConfigError);
    try {
      loadAnthropicConfig({ ANTHROPIC_API_KEY: "   " });
    } catch (e) {
      expect((e as Error).message).toBe("Falta la variable de entorno ANTHROPIC_API_KEY");
    }
  });

  it("usa los modelos por defecto por rol y permite cambiarlos por variable", () => {
    const cfg = loadAnthropicConfig(ENV);
    expect(cfg.models).toEqual(DEFAULT_MODELS);
    const custom = loadAnthropicConfig({ ...ENV, AI_MODEL_GENERATOR: "modelo-x", AI_MODEL_ANALYZER: "modelo-y" });
    expect(custom.models).toMatchObject({ generator: "modelo-x", analyzer: "modelo-y", validator: DEFAULT_MODELS.validator });
  });

  it("rechaza un timeout no válido", () => {
    expect(() => loadAnthropicConfig({ ...ENV, AI_TIMEOUT_MS: "-1" })).toThrow(LlmConfigError);
  });
});

describe("petición: formato de la API de Messages", () => {
  it("envía la clave en cabecera, el modelo del rol y una herramienta forzada con el esquema", async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse(200, toolUse({ result: { intent: "greeting", requiresHuman: false } })));
    const llm = llmWith(fetch);

    const res = await llm.generateStructured({
      role: "analyzer",
      schema: SCHEMA,
      messages: [
        { role: "system", content: "Eres el clasificador." },
        { role: "user", content: "Hola" },
      ],
    });

    expect(res.ok).toBe(true);
    const call = calls[0]!;
    expect(call.url).toBe("https://api.anthropic.com/v1/messages");
    const headers = call.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(KEY);
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(call.body).toMatchObject({
      model: DEFAULT_MODELS.analyzer,
      system: "Eres el clasificador.",
      messages: [{ role: "user", content: "Hola" }],
      tool_choice: { type: "tool", name: "emitir_resultado" },
    });
    const tool = (call.body.tools as Array<{ input_schema: { type: string } }>)[0]!;
    expect(tool.input_schema.type).toBe("object");
  });

  it("nunca incluye la clave en el cuerpo ni en la URL", async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse(200, toolUse({ result: { intent: "other", requiresHuman: false } })));
    await llmWith(fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [{ role: "user", content: "x" }] });
    expect(JSON.stringify(calls[0]!.body)).not.toContain(KEY);
    expect(calls[0]!.url).not.toContain(KEY);
  });

  it("el rol generator usa el modelo de generación", async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse(200, toolUse({ result: { intent: "other", requiresHuman: false } })));
    await llmWith(fetch).generateStructured({ role: "generator", schema: SCHEMA, messages: [{ role: "user", content: "x" }] });
    expect(calls[0]!.body.model).toBe(DEFAULT_MODELS.generator);
  });

  it("rol desconocido: error sin llamar a la red", async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse(200, {}));
    const res = await llmWith(fetch).generateStructured({ role: "otro", schema: SCHEMA, messages: [] });
    expect(res).toMatchObject({ ok: false, error: { code: "LLM_ROLE" } });
    expect(calls).toHaveLength(0);
  });
});

describe("respuesta: validación de la salida estructurada", () => {
  it("devuelve el valor validado por el esquema", async () => {
    const { fetch } = fakeFetch(() => jsonResponse(200, toolUse({ result: { intent: "greeting", requiresHuman: false } })));
    const res = await llmWith(fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [{ role: "user", content: "hola" }] });
    expect(res).toEqual({ ok: true, value: { intent: "greeting", requiresHuman: false } });
  });

  it("una salida que no cumple el esquema es LLM_SCHEMA", async () => {
    const { fetch } = fakeFetch(() => jsonResponse(200, toolUse({ result: { intent: "inventada", requiresHuman: "sí" } })));
    const res = await llmWith(fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(res).toMatchObject({ ok: false, error: { code: "LLM_SCHEMA" } });
  });

  it("sin bloque tool_use no hay salida estructurada", async () => {
    const { fetch } = fakeFetch(() => jsonResponse(200, { content: [{ type: "text", text: "Hola" }] }));
    const res = await llmWith(fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(res).toMatchObject({ ok: false, error: { code: "LLM_NO_STRUCTURED_OUTPUT" } });
  });

  it("respuesta que no es JSON es LLM_BAD_RESPONSE", async () => {
    const { fetch } = fakeFetch(() => new Response("<html>", { status: 200 }));
    const res = await llmWith(fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(res).toMatchObject({ ok: false, error: { code: "LLM_BAD_RESPONSE" } });
  });
});

describe("errores del proveedor: códigos sin fugas de datos", () => {
  it.each([
    [401, "LLM_AUTH"],
    [403, "LLM_AUTH"],
    [429, "LLM_RATE_LIMIT"],
    [500, "LLM_UNAVAILABLE"],
    [503, "LLM_UNAVAILABLE"],
    [400, "LLM_HTTP"],
  ])("HTTP %s → %s", async (status, code) => {
    const { fetch } = fakeFetch(() => jsonResponse(status, { error: { type: "tipo_x", message: `contenía ${KEY}` } }));
    const res = await llmWith(fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(res).toMatchObject({ ok: false, error: { code } });
    if (!res.ok) {
      expect(res.error.message).toContain(String(status));
      expect(res.error.message).not.toContain(KEY);
    }
  });

  it("el tipo de error del proveedor se incluye, pero no su mensaje libre", async () => {
    const { fetch } = fakeFetch(() => jsonResponse(429, { error: { type: "rate_limit_error", message: "detalle libre" } }));
    const res = await llmWith(fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.message).toContain("rate_limit_error");
      expect(res.error.message).not.toContain("detalle libre");
    }
  });

  it("fallo de red: LLM_NETWORK sin el texto del error original", async () => {
    const fetch: FetchLike = async () => {
      throw new TypeError(`fallo con la clave ${KEY}`);
    };
    const res = await llmWith(fetch).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(res).toMatchObject({ ok: false, error: { code: "LLM_NETWORK" } });
    if (!res.ok) expect(res.error.message).not.toContain(KEY);
  });

  it("sin respuesta dentro del plazo: LLM_TIMEOUT y la petición se aborta", async () => {
    let aborted = false;
    const fetch: FetchLike = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("abortado"));
        });
      });
    const res = await llmWith(fetch, 20).generateStructured({ role: "analyzer", schema: SCHEMA, messages: [] });
    expect(res).toMatchObject({ ok: false, error: { code: "LLM_TIMEOUT" } });
    expect(aborted).toBe(true);
  });
});

describe("mapeo de mensajes y esquema", () => {
  it("el sistema se une en un bloque y los turnos del mismo rol se fusionan", () => {
    const out = toApiMessages([
      { role: "system", content: "A" },
      { role: "system", content: "B" },
      { role: "user", content: "u1" },
      { role: "tool", content: "t1" },
      { role: "assistant", content: "a1" },
    ]);
    expect(out.system).toBe("A\n\nB");
    expect(out.messages).toEqual([
      { role: "user", content: "u1\n\nt1" },
      { role: "assistant", content: "a1" },
    ]);
  });

  it("el esquema de salida tiene raíz de tipo objeto y sin $schema", () => {
    const json = jsonSchemaFor(GeneratorOutput);
    expect(json.type).toBe("object");
    expect(json).not.toHaveProperty("$schema");
    expect(jsonSchemaFor(AnalyzerOutput).type).toBe("object");
  });

  it("extrae el input del bloque tool_use correcto", () => {
    expect(extractToolInput({ content: [{ type: "text" }, { type: "tool_use", name: "emitir_resultado", input: { a: 1 } }] })).toEqual({ a: 1 });
    expect(extractToolInput({ content: [{ type: "tool_use", name: "otra", input: {} }] })).toBeNull();
    expect(extractToolInput({})).toBeNull();
  });

  it("el adaptador implementa LLMPort", () => {
    const { fetch } = fakeFetch(() => jsonResponse(200, {}));
    expect(llmWith(fetch)).toBeInstanceOf(AnthropicLLM);
  });
});
