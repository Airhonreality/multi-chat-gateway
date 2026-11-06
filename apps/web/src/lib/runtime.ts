import { loadEnv } from "@agency/core";
import { bootMock, type MockContainer } from "@agency/mock";

/**
 * Punto de entrada de la aplicación para el contenedor. Es el único lugar que lee
 * MOCK_SCENARIO del entorno: el resto de paquetes recibe el valor por parámetro.
 *
 * Se guarda en globalThis para que el modo de desarrollo de Next no cree un contenedor
 * nuevo (con estado vacío) en cada módulo o ruta.
 */
export interface MockRuntime {
  mode: "mock";
  container: MockContainer;
}

const SLOT = Symbol.for("agency.mock-runtime");

export function getRuntime(): Promise<MockRuntime> {
  const holder = globalThis as unknown as Record<symbol, Promise<MockRuntime> | undefined>;
  holder[SLOT] ??= buildRuntime();
  return holder[SLOT];
}

async function buildRuntime(): Promise<MockRuntime> {
  const env = loadEnv(process.env);
  if (env.mode !== "mock") {
    throw new Error(
      "[web] DATA_MODE=live todavía no tiene adaptadores para la bandeja (se conectan en E5/E6).",
    );
  }
  const container = await bootMock({ env: process.env, scenario: process.env.MOCK_SCENARIO });
  return { mode: "mock", container };
}
