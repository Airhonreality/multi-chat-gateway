import type { ProviderFetchLike as FetchLike } from "@agency/llm-provider";

/*
 * Proveedor simulado para pruebas: responde por ruta con respuestas fijas y guarda cada petición.
 * Nunca abre red: el `fetch` se inyecta en todas las funciones que lo necesitan.
 */

export interface RecordedCall {
  url: string;
  method: string;
  authorization: string | null;
  body: unknown;
}

export interface FakeProviderOptions {
  /** Estado de /models. Por defecto 200 con una lista de dos modelos. */
  modelsStatus?: number;
  modelsBody?: unknown;
  /** Estado de /chat/completions. Por defecto 200 con un cuerpo vacío válido para la prueba de 1 token. */
  chatStatus?: number;
  chatBody?: unknown;
  /** Si está definido, /models lanza este error (simula un fallo de red). */
  networkError?: Error;
}

export const FAKE_MODELS = {
  data: [
    {
      id: "vendor/alpha",
      name: "Alpha",
      context_length: 128000,
      pricing: { prompt: "0.000001", completion: "0.000004" },
      supported_parameters: ["tools", "temperature"],
    },
    {
      id: "vendor/beta",
      name: "Beta",
      context_length: 32000,
      pricing: { prompt: "0.0000005", completion: "0.000002" },
      supported_parameters: ["temperature"],
    },
  ],
};

export function fakeProvider(opts: FakeProviderOptions = {}): { fetch: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body: unknown = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ url, method: init.method, authorization: headers.authorization ?? null, body });
    if (url.endsWith("/models")) {
      if (opts.networkError) throw opts.networkError;
      return json(opts.modelsBody ?? FAKE_MODELS, opts.modelsStatus ?? 200);
    }
    return json(opts.chatBody ?? { choices: [{ message: { content: "ok" } }] }, opts.chatStatus ?? 200);
  };
  return { fetch, calls };
}

function json(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}
