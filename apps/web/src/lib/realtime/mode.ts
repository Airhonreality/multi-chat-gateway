import { AblyRealtimeAdapter, createAblyRestClient, type AblyRealtimeError } from "@agency/realtime-ably";
import type { RealtimePort } from "@agency/core";

/**
 * Modo de realtime (REALTIME_MODE). `sse` es el bus propio en proceso (por defecto, sin cambios).
 * `ably` publica en Ably y emite tokens con capacidades restringidas (docs/03-mensajeria.md §6).
 * Solo se acepta con DATA_MODE=live: el bus en proceso es lo que usan el stream SSE y el mock.
 */
export const REALTIME_MODES = ["sse", "ably"] as const;
export type RealtimeMode = (typeof REALTIME_MODES)[number];

export function parseRealtimeMode(value: string | undefined): RealtimeMode {
  if (value === undefined || value === "") return "sse";
  if ((REALTIME_MODES as readonly string[]).includes(value)) return value as RealtimeMode;
  throw new Error("[realtime] REALTIME_MODE debe ser sse o ably");
}

/** Modo leído del entorno en cada petición: un valor inválido falla en la ruta, no en silencio. */
export function currentRealtimeMode(env: Record<string, string | undefined> = process.env): RealtimeMode {
  return parseRealtimeMode(env.REALTIME_MODE);
}

/**
 * Adaptador de realtime para el contenedor live. Devuelve `undefined` en modo sse para que el
 * contenedor use su bus en proceso. La clave se lee de ABLY_API_KEY (validada por loadEnv).
 */
export function realtimeFromEnv(
  mode: RealtimeMode,
  env: { DATA_MODE?: string | undefined; ABLY_API_KEY?: string | undefined },
): RealtimePort | undefined {
  if (mode === "sse") return undefined;
  if (env.DATA_MODE !== "live") throw new Error("[realtime] REALTIME_MODE=ably requiere DATA_MODE=live");
  if (!env.ABLY_API_KEY) throw new Error("[realtime] REALTIME_MODE=ably requiere ABLY_API_KEY");
  return new AblyRealtimeAdapter(createAblyRestClient(env.ABLY_API_KEY));
}

/** Adaptador de Ably del contenedor, o error si el contenedor no usa Ably. Comprueba por forma. */
export function ablyAdapterOf(realtime: unknown): AblyRealtimeAdapter {
  const candidate = realtime as Partial<AblyRealtimeAdapter> | null;
  if (!candidate || typeof candidate.createTokenRequest !== "function") {
    throw new Error("[realtime] el contenedor no usa el adaptador de Ably");
  }
  return realtime as AblyRealtimeAdapter;
}

/** Código del error del adaptador para logs (el mensaje ya es fijo y sin datos del proveedor). */
export function ablyErrorCode(error: unknown): string {
  const named = error as Partial<AblyRealtimeError> | null;
  return named?.name === "AblyRealtimeError" && typeof named.code === "string" ? named.code : "UNKNOWN";
}
