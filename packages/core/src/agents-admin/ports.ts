import type { AgentDefinition, FlowDefinition, JsonSchemaNode } from "@agency/contracts";

/*
 * Puertos de la administración de agentes. Son estructuralmente compatibles con los repositorios
 * de packages/db (agents-repo.ts), pero core no los importa: packages/db implementa estas
 * interfaces y la composición (apps/*) las conecta.
 */

/* ------------------------------------------------------------------ */
/*  Agentes y flujos                                                  */
/* ------------------------------------------------------------------ */

export interface PublicacionEntrada {
  config: unknown;
  createdByMembershipId?: string | null;
}

export interface AgenteRegistro {
  /** Id interno del repositorio. */
  id: string;
  /** Id de la definición (`AgentDefinition.id`), el que usan los flujos en `agenteId`. Lo expone el repositorio. */
  slug: string | null;
  name: string;
  latestVersion: number | null;
}

export interface AgenteVersionRegistro {
  id: string;
  agentId: string;
  version: number;
  config: AgentDefinition;
  contentHash: string;
}

export interface AgentRepositoryPort {
  create(organizationId: string, input: PublicacionEntrada): Promise<{ agent: AgenteRegistro; version: AgenteVersionRegistro }>;
  publishVersion(organizationId: string, agentId: string, input: PublicacionEntrada): Promise<AgenteVersionRegistro>;
  getPublishedVersion(organizationId: string, agentId: string): Promise<AgenteVersionRegistro | null>;
  list(organizationId: string): Promise<AgenteRegistro[]>;
}

export interface FlujoRegistro {
  /** Id interno del repositorio. */
  id: string;
  /** Id de la definición (`FlowDefinition.id`). Lo expone el repositorio. */
  slug: string | null;
  name: string;
  latestVersion: number | null;
}

export interface FlujoVersionRegistro {
  id: string;
  flowId: string;
  version: number;
  graph: FlowDefinition;
  contentHash: string;
}

export interface FlowRepositoryPort {
  create(organizationId: string, input: PublicacionEntrada): Promise<{ flow: FlujoRegistro; version: FlujoVersionRegistro }>;
  publishVersion(organizationId: string, flowId: string, input: PublicacionEntrada): Promise<FlujoVersionRegistro>;
  getPublishedVersion(organizationId: string, flowId: string): Promise<FlujoVersionRegistro | null>;
  list(organizationId: string): Promise<FlujoRegistro[]>;
}

/* ------------------------------------------------------------------ */
/*  Fuentes de herramientas                                           */
/* ------------------------------------------------------------------ */

export type FuenteTipo = "mcp" | "base_datos" | "http";

export interface FuenteRegistro {
  id: string;
  name: string;
  kind: FuenteTipo;
  config: Record<string, unknown>;
  /** Referencias a secretos. Core no las interpreta, pero deben conservarse al guardar. */
  secretRefs: unknown[];
  enabled: boolean;
}

export interface HerramientaFuenteRegistro {
  id: string;
  toolId: string;
  inputSchema: JsonSchemaNode;
  readOnly: boolean;
  enabled: boolean;
}

export interface FuenteConHerramientas {
  source: FuenteRegistro;
  tools: HerramientaFuenteRegistro[];
}

export interface GuardarFuenteEntrada {
  name: string;
  kind: FuenteTipo;
  config: unknown;
  secretRefs?: unknown;
  enabled?: boolean;
  /** Sustituyen por completo a las herramientas anteriores de la fuente. */
  tools: unknown[];
}

export interface ToolSourceRepositoryPort {
  /** Crea o actualiza la fuente (clave: organización y nombre) y sustituye sus herramientas, en una transacción. */
  saveSource(organizationId: string, input: GuardarFuenteEntrada): Promise<FuenteConHerramientas>;
  getSource(organizationId: string, name: string): Promise<FuenteConHerramientas | null>;
  list(organizationId: string): Promise<FuenteConHerramientas[]>;
}

/** Herramienta tal como la publica el servidor, antes de validarla en core. */
export interface HerramientaDescubierta {
  /** Id completo que propone el adaptador: `mcp.<servidor>.<nombre>`. */
  id: string;
  descripcion?: string;
  /** JSON Schema sin validar; core decide si es soportado. */
  inputSchema: unknown;
  /** true solo si el servidor declara solo lectura. */
  readOnly: boolean;
}

/**
 * Descubrimiento de herramientas de un servidor MCP. Lo implementa un adaptador (packages/mcp-client);
 * core no lo importa. Si falla, lanza: el caso de uso no guarda nada.
 */
export interface McpDiscoveryPort {
  descubrir(fuente: { name: string; kind: FuenteTipo; config: Record<string, unknown> }): Promise<HerramientaDescubierta[]>;
}

/* ------------------------------------------------------------------ */
/*  Dependencias de los casos de uso                                  */
/* ------------------------------------------------------------------ */

/**
 * Unidad de trabajo de la administración de agentes. `ejecutar` da a `fn` puertos ligados a una
 * única transacción con el contexto de la organización (RLS). Si `fn` lanza, no queda nada escrito.
 * Lo implementa packages/db (AgentesUnitOfWork). Core no importa la base: la composición la inyecta.
 */
export interface UnidadAgentes {
  ejecutar<T>(organizationId: string, fn: (deps: AgentesAdminDeps) => Promise<T>): Promise<T>;
}

export interface AgentesAdminDeps {
  agents: AgentRepositoryPort;
  flows: FlowRepositoryPort;
  tools: ToolSourceRepositoryPort;
  /**
   * Opcional. Con ella, `aplicarConfiguracion` escribe todo el documento en una sola transacción.
   * Sin ella, las escrituras van una a una y un fallo deja lo anterior escrito.
   */
  unidad?: UnidadAgentes;
}

export interface OpcionesPublicacion {
  createdByMembershipId?: string | null;
}
