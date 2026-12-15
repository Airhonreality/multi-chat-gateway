import { z } from "zod";
import { err, ok, type Result } from "@agency/core";
import { providerRequest, type FetchLike, type LlmFailure } from "./openai-compatible";

/*
 * Descubrimiento de modelos: pregunta al proveedor qué modelos tiene, en vez de fijarlos en el código.
 * El formato es el de OpenRouter (`data[]` con `id`, `name`, `context_length`, `pricing` en USD por
 * token como texto y `supported_parameters`). Los campos ausentes no rompen la lectura: se dejan en null.
 *
 * Importante: en OpenRouter la lista de modelos es pública, así que listar NO valida la clave.
 * Para eso existe `probeModel`, que hace una llamada mínima.
 */

export interface ProviderModel {
  id: string;
  name: string;
  contextLength: number | null;
  /** USD por millón de tokens de entrada / salida. null si el proveedor no lo informa. */
  inputUsdPerMTok: number | null;
  outputUsdPerMTok: number | null;
  supportsTools: boolean;
}

const ModelEntry = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  context_length: z.number().nullish(),
  pricing: z
    .object({ prompt: z.union([z.string(), z.number()]).nullish(), completion: z.union([z.string(), z.number()]).nullish() })
    .nullish(),
  supported_parameters: z.array(z.string()).nullish(),
});

const ModelList = z.object({ data: z.array(z.unknown()) });

/** USD por token (texto o número) a USD por millón. Devuelve null si no es un número finito ≥ 0. */
export function perMTok(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 1_000_000 * 1e6) / 1e6;
}

/** Lee la respuesta de `/models`. Entradas sin `id` se descartan (sin error global). */
export function parseModelList(payload: unknown): ProviderModel[] {
  const list = ModelList.safeParse(payload);
  if (!list.success) return [];
  const out: ProviderModel[] = [];
  for (const raw of list.data.data) {
    const entry = ModelEntry.safeParse(raw);
    if (!entry.success) continue;
    const m = entry.data;
    out.push({
      id: m.id,
      name: m.name ?? m.id,
      contextLength: m.context_length ?? null,
      inputUsdPerMTok: perMTok(m.pricing?.prompt),
      outputUsdPerMTok: perMTok(m.pricing?.completion),
      supportsTools: (m.supported_parameters ?? []).includes("tools"),
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export async function listModels(opts: {
  baseUrl: string;
  apiKey?: string | null;
  timeoutMs: number;
  extraHeaders?: Record<string, string>;
  fetch: FetchLike;
}): Promise<Result<ProviderModel[], LlmFailure>> {
  const response = await providerRequest(
    {
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey ?? null,
      timeoutMs: opts.timeoutMs,
      ...(opts.extraHeaders ? { extraHeaders: opts.extraHeaders } : {}),
      fetch: opts.fetch,
    },
    "GET",
    "/models",
  );
  if (!response.ok) return err(response.error);
  const models = parseModelList(response.payload);
  if (models.length === 0) return err({ code: "LLM_NO_MODELS", message: "El proveedor no devolvió modelos reconocibles" });
  return ok(models);
}

/**
 * Comprueba que la clave funciona y que el modelo responde: una llamada de chat de 1 token. Es el
 * único chequeo real de la clave en OpenRouter. Cuesta céntimos de fracción; conviene hacerla solo
 * al guardar o al cambiar de modelo.
 */
export async function probeModel(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  extraHeaders?: Record<string, string>;
  fetch: FetchLike;
}): Promise<Result<{ model: string }, LlmFailure>> {
  const response = await providerRequest(
    {
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
      timeoutMs: opts.timeoutMs,
      ...(opts.extraHeaders ? { extraHeaders: opts.extraHeaders } : {}),
      fetch: opts.fetch,
    },
    "POST",
    "/chat/completions",
    { model: opts.model, max_tokens: 1, messages: [{ role: "user", content: "ping" }] },
  );
  if (!response.ok) return err(response.error);
  return ok({ model: opts.model });
}
