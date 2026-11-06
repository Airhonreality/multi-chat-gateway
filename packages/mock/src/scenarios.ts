/**
 * Escenarios nombrados del modo mock (doc 07, E2).
 *
 * Activación: variable de entorno `MOCK_SCENARIO` (leída por MockContainer si
 * no se pasa `scenario` explícito). Sin variable, el mock arranca en el camino
 * feliz. Un valor desconocido lanza un error que enumera los valores válidos.
 */

export const MOCK_SCENARIOS = [
  "inbox-vacia",
  "cliente-enojado",
  "envio-fallido",
  "envio-desconocido",
  "ventana-cerrada",
  "conflicto-automode",
  "datos-desactualizados",
  "llm-lento",
  "llm-error",
] as const;

export type MockScenario = (typeof MOCK_SCENARIOS)[number];

export const MOCK_SCENARIO_ENV = "MOCK_SCENARIO";

/** Instante de referencia de todos los fixtures. El reloj simulado arranca aquí. */
export const MOCK_BASE_TIME = new Date("2024-01-01T00:00:00Z");

/** Retardo del LLM en el escenario llm-lento (ms). */
export const LLM_SLOW_SCENARIO_MS = 2000;

/** Antigüedad (días) con la que el escenario datos-desactualizados marca los registros. */
export const STALE_SOURCE_AGE_DAYS = 90;

export const SCENARIO_DESCRIPTIONS: Record<MockScenario, string> = {
  "inbox-vacia": "La organización de prueba no tiene conversaciones.",
  "cliente-enojado": "El analizador LLM marca todo mensaje como hostil y requiere humano.",
  "envio-fallido": "Los dos primeros envíos fallan: transitorio y luego permanente.",
  "envio-desconocido": "Todo envío devuelve resultado unknown (sin id de proveedor).",
  "ventana-cerrada": "El reloj avanza 25 h: los envíos de texto fuera de ventana de 24 h se rechazan.",
  "conflicto-automode": "Una conversación con IA activa tiene una ejecución con versión obsoleta.",
  "datos-desactualizados": "El conector de fuentes devuelve registros con sourceUpdatedAt de hace 90 días.",
  "llm-lento": "Cada llamada al LLM tarda 2 s.",
  "llm-error": "Cada llamada al LLM devuelve LLM_ERROR.",
};

export function isMockScenario(value: string): value is MockScenario {
  return (MOCK_SCENARIOS as readonly string[]).includes(value);
}

/**
 * Interpreta el valor de MOCK_SCENARIO. Vacío o ausente → undefined (camino feliz).
 * Valor desconocido → Error con la lista de valores válidos.
 */
export function parseMockScenario(raw: string | null | undefined): MockScenario | undefined {
  if (raw === null || raw === undefined) return undefined;
  const value = raw.trim();
  if (value === "") return undefined;
  if (isMockScenario(value)) return value;
  throw new Error(
    `[mock] escenario desconocido "${value}" en ${MOCK_SCENARIO_ENV}. ` +
      `Valores válidos: ${MOCK_SCENARIOS.join(", ")}`,
  );
}

/** true si `updatedAt` es anterior a `now` por más de `maxAgeDays`. */
export function isStaleSource(
  sourceUpdatedAt: string | undefined,
  now: Date,
  maxAgeDays = 30,
): boolean {
  if (!sourceUpdatedAt) return true;
  const ageMs = now.getTime() - new Date(sourceUpdatedAt).getTime();
  return ageMs > maxAgeDays * 24 * 60 * 60 * 1000;
}
