import { z } from "zod";
import { err, ok, type LLMPort, type Result } from "@agency/core";
import type { AnthropicConfig, LlmRole } from "./config";

/**
 * Adaptador de `LLMPort` sobre la API de Messages de Anthropic, con `fetch` inyectado.
 * No importa ningún SDK. La salida estructurada se obtiene forzando una herramienta cuyo
 * esquema de entrada es el del llamador, y se valida de nuevo con Zod al recibirla.
 *
 * Sin llamadas reales en E9: las pruebas usan un `fetch` simulado.
 */

/** Subconjunto de RequestInit que usa el adaptador (evita depender de los tipos de DOM). */
export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}

export type FetchLike = (input: string, init: FetchInit) => Promise<Response>;

export interface AnthropicLLMOptions {
  config: AnthropicConfig;
  fetch: FetchLike;
}

const API_VERSION = "2023-06-01";
const TOOL_NAME = "emitir_resultado";

interface ApiMessage {
  role: "user" | "assistant";
  content: string;
}

/** Une el sistema en un único bloque y fusiona turnos consecutivos del mismo rol. */
export function toApiMessages(messages: Array<{ role: string; content: string }>): { system: string; messages: ApiMessage[] } {
  const system: string[] = [];
  const out: ApiMessage[] = [];
  for (const m of messages) {
    if (m.role === "system") {
      system.push(m.content);
      continue;
    }
    // Las salidas de herramientas viajan como datos en un turno de usuario.
    const role: ApiMessage["role"] = m.role === "assistant" ? "assistant" : "user";
    const last = out[out.length - 1];
    if (last && last.role === role) {
      last.content = `${last.content}\n\n${m.content}`;
    } else {
      out.push({ role, content: m.content });
    }
  }
  return { system: system.join("\n\n"), messages: out };
}

/** JSON Schema de la salida, con raíz `object` (requisito de la API). */
export function jsonSchemaFor(schema: z.ZodType): Record<string, unknown> {
  const wrapper = z.object({ result: schema });
  const json = z.toJSONSchema(wrapper, { unrepresentable: "any", io: "output" }) as Record<string, unknown>;
  const { $schema: _ignored, ...rest } = json;
  return rest;
}

/** Códigos de error sin datos del cliente ni de la clave. */
function httpCode(status: number): string {
  if (status === 401 || status === 403) return "LLM_AUTH";
  if (status === 429) return "LLM_RATE_LIMIT";
  if (status >= 500) return "LLM_UNAVAILABLE";
  return "LLM_HTTP";
}

export class AnthropicLLM implements LLMPort {
  constructor(private readonly opts: AnthropicLLMOptions) {}

  async generateStructured<T>(args: {
    role: string;
    schema: z.ZodType<T>;
    messages: Array<{ role: string; content: string }>;
    tools?: Array<{ name: string; parameters: z.ZodType }>;
  }): Promise<Result<T, { code: string; message: string }>> {
    const role = args.role as LlmRole;
    const model = this.opts.config.models[role];
    if (!model) return err({ code: "LLM_ROLE", message: `Rol de modelo desconocido: ${args.role}` });

    const { system, messages } = toApiMessages(args.messages);
    const body = {
      model,
      max_tokens: this.opts.config.maxTokens,
      system,
      messages,
      tools: [
        {
          name: TOOL_NAME,
          description: "Devuelve el resultado estructurado solicitado.",
          input_schema: jsonSchemaFor(args.schema),
        },
      ],
      tool_choice: { type: "tool", name: TOOL_NAME },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.config.timeoutMs);
    let response: Response;
    try {
      response = await this.opts.fetch(`${this.opts.config.baseUrl}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": this.opts.config.apiKey,
          "anthropic-version": API_VERSION,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      const aborted = controller.signal.aborted;
      return err({
        code: aborted ? "LLM_TIMEOUT" : "LLM_NETWORK",
        message: aborted ? "El proveedor no respondió a tiempo" : "Error de red con el proveedor",
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const type = await readErrorType(response);
      return err({
        code: httpCode(response.status),
        message: `El proveedor respondió ${response.status}${type ? ` (${type})` : ""}`,
      });
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return err({ code: "LLM_BAD_RESPONSE", message: "Respuesta del proveedor no es JSON" });
    }

    const block = extractToolInput(payload);
    if (block === null) {
      return err({ code: "LLM_NO_STRUCTURED_OUTPUT", message: "El proveedor no devolvió la salida estructurada" });
    }
    const wrapped = z.object({ result: args.schema }).safeParse(block);
    if (!wrapped.success) {
      return err({ code: "LLM_SCHEMA", message: "Salida no válida para el esquema" });
    }
    return ok(wrapped.data.result);
  }
}

async function readErrorType(response: Response): Promise<string | null> {
  try {
    const data: unknown = await response.json();
    const type = (data as { error?: { type?: unknown } } | null)?.error?.type;
    return typeof type === "string" ? type.slice(0, 64) : null;
  } catch {
    return null;
  }
}

/** Extrae el `input` del bloque `tool_use` de la respuesta. */
export function extractToolInput(payload: unknown): unknown | null {
  const content = (payload as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (
      typeof block === "object" &&
      block !== null &&
      (block as { type?: unknown }).type === "tool_use" &&
      (block as { name?: unknown }).name === TOOL_NAME
    ) {
      return (block as { input?: unknown }).input ?? null;
    }
  }
  return null;
}
