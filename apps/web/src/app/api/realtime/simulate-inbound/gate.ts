/**
 * Puerta de la entrada simulada (E6, cierre de desviación a). La ruta responde 404 salvo que
 * DATA_MODE=mock y NODE_ENV!=production. Es una función pura para poder probarla sin servidor.
 */
export interface SimulationGateEnv {
  DATA_MODE?: string | undefined;
  NODE_ENV?: string | undefined;
}

export function simulateInboundEnabled(env: SimulationGateEnv): boolean {
  return env.DATA_MODE === "mock" && env.NODE_ENV !== "production";
}
