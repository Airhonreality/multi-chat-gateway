import type { AgentDefinition } from "@agency/contracts";
import type {
  AgentRepositoryPort,
  AgenteRegistro,
  AgenteVersionRegistro,
  FlowRepositoryPort,
  FlujoRegistro,
  FlujoVersionRegistro,
} from "./ports";

/*
 * Índices por slug (id de la definición) de agentes y flujos de una organización. Los flujos
 * referencian agentes por slug, así que aquí se resuelve qué versión publicada usa cada uno.
 */

export interface AgenteIndexado {
  registro: AgenteRegistro;
  /** null si el agente existe pero no tiene versión publicada. */
  publicada: AgenteVersionRegistro | null;
}

export interface FlujoIndexado {
  registro: FlujoRegistro;
  publicada: FlujoVersionRegistro | null;
}

export async function indexarAgentes(
  organizationId: string,
  repo: AgentRepositoryPort,
): Promise<Map<string, AgenteIndexado>> {
  const indice = new Map<string, AgenteIndexado>();
  for (const registro of await repo.list(organizationId)) {
    if (registro.slug === null) continue; // sin versión publicada no hay id de definición: nada puede referenciarlo
    const publicada = await repo.getPublishedVersion(organizationId, registro.id);
    indice.set(registro.slug, { registro, publicada });
  }
  return indice;
}

export async function indexarFlujos(organizationId: string, repo: FlowRepositoryPort): Promise<Map<string, FlujoIndexado>> {
  const indice = new Map<string, FlujoIndexado>();
  for (const registro of await repo.list(organizationId)) {
    if (registro.slug === null) continue; // sin versión publicada no hay id de definición: nada puede referenciarlo
    const publicada = await repo.getPublishedVersion(organizationId, registro.id);
    indice.set(registro.slug, { registro, publicada });
  }
  return indice;
}

/** Definición publicada por slug. Un agente sin versión aparece con null: existe, pero no es usable. */
export function definicionesDisponibles(indice: Map<string, AgenteIndexado>): Map<string, AgentDefinition | null> {
  const mapa = new Map<string, AgentDefinition | null>();
  for (const [slug, entrada] of indice) mapa.set(slug, entrada.publicada?.config ?? null);
  return mapa;
}
