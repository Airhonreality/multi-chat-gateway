import type { AgentDefinition } from "@agency/contracts";
import {
  AgentesAdminError,
  type AgenteVersionRegistro,
  type AgentRepositoryPort,
  type FlowRepositoryPort,
  type FuenteConHerramientas,
  type ToolSourceRepositoryPort,
} from "@agency/core";

/*
 * Lectura y ajustes menores de /agentes. Las reglas viven en core (agents-admin) y en la CLI; esta
 * capa solo las llama con dependencias inyectadas. Ningún caso de uso de aquí cambia agentes ni
 * flujos: eso es `pnpm agentes`.
 */

/** Lectura de versiones de agente. El puerto de core solo expone la publicada; el historial pide cada versión. */
export interface AgentesLecturaPort extends AgentRepositoryPort {
  getVersion(organizationId: string, agentId: string, version: number): Promise<AgenteVersionRegistro | null>;
}

/** Flujo activo (app_settings `flujo_activo`). */
export interface MotorFlujosPort {
  activo(): Promise<string | null>;
  activar(slug: string): Promise<void>;
  desactivar(): Promise<void>;
}

export interface AgentesDeps {
  organizationId: string;
  membershipId: string | null;
  agents: AgentesLecturaPort;
  flows: FlowRepositoryPort;
  tools: ToolSourceRepositoryPort;
  motor: MotorFlujosPort;
}

export interface FilaAgente {
  slug: string | null;
  nombre: string;
  /** Versión publicada (número) o null si no hay versión publicada. */
  version: number | null;
  modelo: string | null;
  conexion: string | null;
}

export interface VersionHistorial {
  version: number;
  actual: boolean;
}

export interface DetalleAgente {
  slug: string;
  nombre: string;
  version: number | null;
  /** Configuración publicada (solo lectura). Null si no hay versión publicada. */
  config: AgentDefinition | null;
  historial: VersionHistorial[];
}

export interface FilaFlujo {
  slug: string | null;
  nombre: string;
  version: number | null;
  activo: boolean;
}

export interface PanelFlujos {
  activo: string | null;
  filas: FilaFlujo[];
}

export async function listarAgentes(deps: AgentesDeps): Promise<FilaAgente[]> {
  const registros = await deps.agents.list(deps.organizationId);
  return Promise.all(
    registros.map(async (registro) => {
      const publicada = await deps.agents.getPublishedVersion(deps.organizationId, registro.id);
      return {
        slug: registro.slug,
        nombre: registro.name,
        version: publicada?.version ?? null,
        modelo: publicada?.config.modelo.nombreModelo ?? null,
        conexion: publicada?.config.modelo.conexionId ?? null,
      };
    }),
  );
}

/** Configuración publicada e historial de versiones de un agente por slug. Null si no existe. */
export async function detalleAgente(deps: AgentesDeps, slug: string): Promise<DetalleAgente | null> {
  const registro = (await deps.agents.list(deps.organizationId)).find((r) => r.slug === slug);
  if (!registro) return null;
  const publicada = await deps.agents.getPublishedVersion(deps.organizationId, registro.id);
  const historial: VersionHistorial[] = [];
  for (let version = registro.latestVersion ?? 0; version >= 1; version -= 1) {
    const existe = await deps.agents.getVersion(deps.organizationId, registro.id, version);
    if (existe) historial.push({ version, actual: publicada?.version === version });
  }
  return {
    slug,
    nombre: registro.name,
    version: publicada?.version ?? null,
    config: publicada?.config ?? null,
    historial,
  };
}

export async function listarFlujos(deps: AgentesDeps): Promise<PanelFlujos> {
  const activo = await deps.motor.activo();
  const registros = await deps.flows.list(deps.organizationId);
  const filas = await Promise.all(
    registros.map(async (registro) => {
      const publicada = await deps.flows.getPublishedVersion(deps.organizationId, registro.id);
      return {
        slug: registro.slug,
        nombre: registro.name,
        version: publicada?.version ?? null,
        activo: registro.slug !== null && registro.slug === activo,
      };
    }),
  );
  return { activo, filas };
}

/**
 * Marca un flujo publicado como activo. Rechaza un flujo sin versión publicada. Es la misma regla
 * que aplica `pnpm agentes flujos activar`.
 */
export async function activarFlujo(
  deps: Pick<AgentesDeps, "organizationId" | "flows" | "motor">,
  slug: string,
): Promise<{ slug: string; version: number }> {
  const registro = (await deps.flows.list(deps.organizationId)).find((r) => r.slug === slug);
  if (!registro) throw new AgentesAdminError("FLUJO_NO_ENCONTRADO", `Flujo no encontrado: ${slug}`);
  const publicada = await deps.flows.getPublishedVersion(deps.organizationId, registro.id);
  if (!publicada) throw new AgentesAdminError("VERSION_NO_PUBLICADA", `El flujo ${slug} no tiene versión publicada`);
  await deps.motor.activar(slug);
  return { slug, version: publicada.version };
}

export async function desactivarFlujo(deps: Pick<AgentesDeps, "motor">): Promise<void> {
  await deps.motor.desactivar();
}

export async function listarFuentes(deps: AgentesDeps): Promise<FuenteConHerramientas[]> {
  return deps.tools.list(deps.organizationId);
}
