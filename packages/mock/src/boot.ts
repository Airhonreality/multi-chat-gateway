import { loadEnv } from "@agency/core";
import { MockContainer } from "./container";
import { parseMockScenario } from "./scenarios";

export interface BootMockOptions {
  /** Variables de entorno ya leídas por el punto de entrada. Este módulo no lee process.env. */
  env: Record<string, string | undefined>;
  /** Valor crudo de MOCK_SCENARIO, leído por el punto de entrada. Ausente → "ninguno". */
  scenario?: string | null;
}

/**
 * Construye el contenedor del modo mock: valida el nivel 0 del entorno, resuelve el escenario
 * de forma explícita y siembra los fixtures. No necesita Docker ni red.
 */
export async function bootMock({ env, scenario }: BootMockOptions): Promise<MockContainer> {
  const resolved = loadEnv(env);
  if (resolved.mode !== "mock") {
    throw new Error("[mock] bootMock solo arranca con DATA_MODE=mock");
  }
  const container = new MockContainer({ scenario: parseMockScenario(scenario) });
  await container.seedFixtures();
  return container;
}
