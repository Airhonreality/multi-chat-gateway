import { listModels, probeModel , type ProviderFetchLike as FetchLike } from "@agency/llm-provider";

/*
 * Comprobación de una clave de proveedor de IA (docs/decisions/e14-agentes-mcp.md, sección 1).
 * Compartida por la pantalla de ajustes, el catálogo de secretos (apps/web/src/lib/secrets/probes.ts)
 * y el comando `pnpm secrets:set`. Los errores se traducen a textos fijos por código: el texto libre
 * del proveedor no sale de aquí. Ni la clave ni el modelo de prueba se devuelven en los fallos.
 *
 * Importante: este módulo se importa desde scripts fuera de Next, así que no usa el alias "@/".
 */

/** Textos fijos por código de fallo. No se reenvía el texto libre del proveedor. */
const FAILURE_TEXT: Record<string, string> = {
  LLM_AUTH: "El proveedor rechazó la clave.",
  LLM_BILLING: "El proveedor indica falta de saldo o de plan.",
  LLM_MODEL_NOT_FOUND: "El modelo de prueba no existe en este proveedor.",
  LLM_RATE_LIMIT: "El proveedor limitó las peticiones. Inténtalo más tarde.",
  LLM_UNAVAILABLE: "El proveedor no está disponible ahora.",
  LLM_TIMEOUT: "El proveedor no respondió a tiempo.",
  LLM_NETWORK: "No se pudo contactar con el proveedor.",
  LLM_NO_MODELS: "El proveedor no devolvió modelos reconocibles.",
};

export function failureText(code: string): string {
  return FAILURE_TEXT[code] ?? "El proveedor no pudo completar la comprobación.";
}

/**
 * Comprobación con la clave: si no hay modelo de prueba, usa el primero de la lista; después hace
 * la llamada mínima de `probeModel`. Es el único chequeo real de la clave en OpenRouter.
 */
export async function probeAccess(opts: {
  baseUrl: string;
  apiKey: string;
  model?: string | undefined;
  timeoutMs: number;
  fetch: FetchLike;
}): Promise<{ ok: true; model: string } | { ok: false; reason: string }> {
  let model = opts.model?.trim() || null;
  if (model === null) {
    const list = await listModels({ baseUrl: opts.baseUrl, apiKey: opts.apiKey, timeoutMs: opts.timeoutMs, fetch: opts.fetch });
    if (!list.ok) return { ok: false, reason: failureText(list.error.code) };
    model = list.value[0]?.id ?? null;
    if (model === null) return { ok: false, reason: failureText("LLM_NO_MODELS") };
  }
  const probe = await probeModel({ baseUrl: opts.baseUrl, apiKey: opts.apiKey, model, timeoutMs: opts.timeoutMs, fetch: opts.fetch });
  if (!probe.ok) return { ok: false, reason: failureText(probe.error.code) };
  return { ok: true, model };
}
