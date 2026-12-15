import { z } from "zod";
import { err, ok, type LLMPort, type Result } from "@agency/core";

/*
 * Adaptador genérico para proveedores con la API de chat completions de OpenAI: OpenRouter, DeepSeek,
 * OpenAI y similares. Cambiar de proveedor es cambiar `baseUrl`, la clave y los nombres de modelo.
 * `fetch` se inyecta: el paquete no abre conexiones por su cuenta.
 *
 * La salida estructurada se pide forzando una herramienta (`tool_choice`) cuyo esquema es el del
 * llamador; la respuesta se valida de nuevo con Zod.
 */

export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}

export type FetchLike = (input: string, init: FetchInit) => Promise<Response>;

export interface OpenAICompatibleConfig {
  /** Sin barra final, p. ej. https://openrouter.ai/api/v1 */
  baseUrl: string;
  apiKey: string;
  /** Nombre de modelo por rol del motor (analyzer, generator, validator). */
  models: Record<string, string>;
  timeoutMs: number;
  maxTokens: number;
  /** Cabeceras opcionales que piden algunos proveedores (p. ej. HTTP-Referer de OpenRouter). */
  extraHeaders?: Record<string, string>;
}

export interface LlmFailure {
  code: string;
  message: string;
}

export type ProviderResponse = { ok: true; payload: unknown } | { ok: false; error: LlmFailure };

const TOOL_NAME = "emitir_resultado";

/** Códigos sin datos del cliente ni de la clave. */
export function httpFailureCode(status: number): string {
  if (status === 401 || status === 403) return "LLM_AUTH";
  if (status === 402) return "LLM_BILLING";
  if (status === 404) return "LLM_MODEL_NOT_FOUND";
  if (status === 429) return "LLM_RATE_LIMIT";
  if (status >= 500) return "LLM_UNAVAILABLE";
  return "LLM_HTTP";
}

/** Roles del motor a roles de chat. El sistema va como mensaje de sistema, sin fusionar turnos. */
export function toChatMessages(messages: Array<{ role: string; content: string }>): Array<{ role: string; content: string }> {
  return messages.map((m) => ({
    role: m.role === "system" ? "system" : m.role === "assistant" ? "assistant" : "user",
    content: m.content,
  }));
}

/** JSON Schema del resultado con raíz `object`, como exigen los proveedores de herramientas. */
export function parametersSchemaFor(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(z.object({ result: schema }), { unrepresentable: "any", io: "output" }) as Record<string, unknown>;
  const { $schema: _ignored, ...rest } = json;
  return rest;
}

/** Extrae `arguments` de la llamada a la herramienta `emitir_resultado`. */
export function extractToolArguments(payload: unknown): string | null {
  const calls = (payload as { choices?: Array<{ message?: { tool_calls?: unknown } }> } | null)?.choices?.[0]?.message?.tool_calls;
  if (!Array.isArray(calls)) return null;
  for (const call of calls) {
    const fn = (call as { function?: { name?: unknown; arguments?: unknown } } | null)?.function;
    if (fn?.name === TOOL_NAME && typeof fn.arguments === "string") return fn.arguments;
  }
  return null;
}

/**
 * Petición HTTP con tiempo de espera y errores mapeados a códigos. Ningún mensaje incluye la clave;
 * el texto del proveedor se recorta a 120 caracteres.
 */
export async function providerRequest(
  opts: { baseUrl: string; apiKey: string | null; timeoutMs: number; extraHeaders?: Record<string, string>; fetch: FetchLike },
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<ProviderResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let response: Response;
  try {
    response = await opts.fetch(`${opts.baseUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
        ...(opts.extraHeaders ?? {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
  } catch {
    const aborted = controller.signal.aborted;
    return {
      ok: false,
      error: {
        code: aborted ? "LLM_TIMEOUT" : "LLM_NETWORK",
        message: aborted ? "El proveedor no respondió a tiempo" : "Error de red con el proveedor",
      },
    };
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const detail = await readErrorMessage(response);
    return {
      ok: false,
      error: {
        code: httpFailureCode(response.status),
        message: `El proveedor respondió ${response.status}${detail ? ` (${detail})` : ""}`,
      },
    };
  }
  try {
    return { ok: true, payload: await response.json() };
  } catch {
    return { ok: false, error: { code: "LLM_BAD_RESPONSE", message: "Respuesta del proveedor no es JSON" } };
  }
}

async function readErrorMessage(response: Response): Promise<string | null> {
  try {
    const data: unknown = await response.json();
    const e = (data as { error?: { message?: unknown; code?: unknown } } | null)?.error;
    const text = typeof e?.message === "string" ? e.message : typeof e?.code === "string" ? e.code : null;
    return text ? text.slice(0, 120) : null;
  } catch {
    return null;
  }
}

export class OpenAICompatibleLLM implements LLMPort {
  constructor(private readonly opts: { config: OpenAICompatibleConfig; fetch: FetchLike }) {}

  async generateStructured<T>(args: {
    role: string;
    schema: z.ZodType<T>;
    messages: Array<{ role: string; content: string }>;
  }): Promise<Result<T, LlmFailure>> {
    const model = this.opts.config.models[args.role];
    if (!model) return err({ code: "LLM_ROLE", message: `Rol de modelo sin configurar: ${args.role}` });

    const body = {
      model,
      max_tokens: this.opts.config.maxTokens,
      messages: toChatMessages(args.messages),
      tools: [
        {
          type: "function",
          function: {
            name: TOOL_NAME,
            description: "Devuelve el resultado estructurado solicitado.",
            parameters: parametersSchemaFor(args.schema),
          },
        },
      ],
      tool_choice: { type: "function", function: { name: TOOL_NAME } },
    };

    const response = await providerRequest(
      {
        baseUrl: this.opts.config.baseUrl,
        apiKey: this.opts.config.apiKey,
        timeoutMs: this.opts.config.timeoutMs,
        ...(this.opts.config.extraHeaders ? { extraHeaders: this.opts.config.extraHeaders } : {}),
        fetch: this.opts.fetch,
      },
      "POST",
      "/chat/completions",
      body,
    );
    if (!response.ok) return err(response.error);

    const argsText = extractToolArguments(response.payload);
    if (argsText === null) return err({ code: "LLM_NO_STRUCTURED_OUTPUT", message: "El proveedor no devolvió la salida estructurada" });
    let parsed: unknown;
    try {
      parsed = JSON.parse(argsText);
    } catch {
      return err({ code: "LLM_BAD_RESPONSE", message: "Los argumentos de la herramienta no son JSON" });
    }
    const wrapped = z.object({ result: args.schema }).safeParse(parsed);
    if (!wrapped.success) return err({ code: "LLM_SCHEMA", message: "Salida no válida para el esquema" });
    return ok(wrapped.data.result);
  }
}
