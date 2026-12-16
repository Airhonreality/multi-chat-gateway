import { and, asc, desc, eq, inArray, max, sql } from "drizzle-orm";
import type { AgentDefinition, FlowDefinition, JsonSchemaNode } from "@agency/contracts";
import type { AgentesAdminDeps, UnidadAgentes } from "@agency/core";
import { type Db, withTenant } from "./connection";
import * as schema from "./schema";
import {
  contentHash,
  parseAgentConfig,
  parseFlowGraph,
  parseSecretRefs,
  parseToolDefs,
  parseToolSourceConfig,
  TOOL_SOURCE_KINDS,
  type SecretRef,
  type ToolSourceKind,
} from "./agent-config";

/*
 * Repositorios del motor de agentes en grafo (docs/decisions/e14-agentes-mcp.md, sección 7).
 *
 * Reglas comunes:
 * - Todo acceso va por `withTenant`: RLS aplica, así que una organización no ve ni modifica
 *   agentes, flujos ni fuentes de otra.
 * - La configuración se valida con los schemas de @agency/contracts ANTES de escribir. Si no
 *   cumple, se lanza ConfigValidationError y no se toca la base.
 * - Las versiones son inmutables (trigger en la migración 0011). Publicar crea una fila nueva con
 *   versión = máximo + 1, dentro de una transacción que bloquea la fila del agente o flujo.
 *
 * Puertos: las interfaces `*RepositoryPort` las usa el dominio. Viven aquí, en packages/db, porque
 * son contratos de persistencia; core no se modifica para ellas.
 */

/* ------------------------------------------------------------------ */
/*  Errores y tipos de registro                                        */
/* ------------------------------------------------------------------ */

/** La entidad no existe en la organización indicada (o no es visible para ella). */
export class NotFoundError extends Error {
  constructor(entidad: string, id: string) {
    super(`${entidad} no encontrado: ${id}`);
    this.name = "NotFoundError";
  }
}

/** Conflicto de unicidad (nombre repetido, herramienta ya publicada por otra fuente). */
export class ConflictError extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "ConflictError";
  }
}

export type EntityStatus = "activo" | "archivado";

export interface AgentRecord {
  id: string;
  organizationId: string;
  name: string;
  /** Id de configuración (`AgentDefinition.id`) de la versión publicada más reciente; null si no tiene versiones. Es el que referencian los flujos. */
  slug: string | null;
  status: EntityStatus;
  /** Número de la versión publicada más reciente, o null si no tiene versiones. */
  latestVersion: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AgentVersionRecord {
  id: string;
  agentId: string;
  version: number;
  config: AgentDefinition;
  contentHash: string;
  createdByMembershipId: string | null;
  createdAt: Date;
}

export interface FlowRecord {
  id: string;
  organizationId: string;
  name: string;
  /** Id de configuración (`FlowDefinition.id`) de la versión publicada más reciente; null si no tiene versiones. */
  slug: string | null;
  status: EntityStatus;
  latestVersion: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface FlowVersionRecord {
  id: string;
  flowId: string;
  version: number;
  graph: FlowDefinition;
  contentHash: string;
  createdByMembershipId: string | null;
  createdAt: Date;
}

export interface ToolSourceRecord {
  id: string;
  organizationId: string;
  name: string;
  kind: ToolSourceKind;
  /** Configuración sin valores de secretos. */
  config: Record<string, unknown>;
  /** Referencias a secretos por nombre; el valor vive cifrado en `secrets`. */
  secretRefs: SecretRef[];
  enabled: boolean;
  updatedAt: Date;
}

export interface ToolDefRecord {
  id: string;
  sourceId: string;
  toolId: string;
  inputSchema: JsonSchemaNode;
  readOnly: boolean;
  enabled: boolean;
}

export interface ToolSourceWithTools {
  source: ToolSourceRecord;
  tools: ToolDefRecord[];
}

export interface SaveToolSourceInput {
  name: string;
  kind: ToolSourceKind;
  config: unknown;
  secretRefs?: unknown;
  enabled?: boolean;
  /** Herramientas de la fuente. Sustituyen por completo a las anteriores. */
  tools: unknown[];
}

/* ------------------------------------------------------------------ */
/*  Puertos                                                            */
/* ------------------------------------------------------------------ */

export interface PublishInput {
  config: unknown;
  createdByMembershipId?: string | null;
}

export interface AgentRepositoryPort {
  /** Crea el agente con su primera versión (versión 1). Ambas filas se escriben en la misma transacción. */
  create(organizationId: string, input: PublishInput): Promise<{ agent: AgentRecord; version: AgentVersionRecord }>;
  /** Publica una nueva versión inmutable del agente. */
  publishVersion(organizationId: string, agentId: string, input: PublishInput): Promise<AgentVersionRecord>;
  /** Versión publicada más reciente, o null si el agente no existe. */
  getPublishedVersion(organizationId: string, agentId: string): Promise<AgentVersionRecord | null>;
  getVersion(organizationId: string, agentId: string, version: number): Promise<AgentVersionRecord | null>;
  list(organizationId: string): Promise<AgentRecord[]>;
}

export interface FlowRepositoryPort {
  create(organizationId: string, input: PublishInput): Promise<{ flow: FlowRecord; version: FlowVersionRecord }>;
  publishVersion(organizationId: string, flowId: string, input: PublishInput): Promise<FlowVersionRecord>;
  getPublishedVersion(organizationId: string, flowId: string): Promise<FlowVersionRecord | null>;
  getVersion(organizationId: string, flowId: string, version: number): Promise<FlowVersionRecord | null>;
  list(organizationId: string): Promise<FlowRecord[]>;
}

export interface ToolSourceRepositoryPort {
  /** Crea o actualiza la fuente (clave: organización + nombre) y sustituye sus herramientas, todo en una transacción. */
  saveSource(organizationId: string, input: SaveToolSourceInput): Promise<ToolSourceWithTools>;
  getSource(organizationId: string, name: string): Promise<ToolSourceWithTools | null>;
  list(organizationId: string): Promise<ToolSourceWithTools[]>;
}

/* ------------------------------------------------------------------ */
/*  Utilidades internas                                                */
/* ------------------------------------------------------------------ */

/** Código de error de Postgres, buscado en la cadena de causas (Drizzle envuelve el error original). */
function pgCode(error: unknown): string | undefined {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Traduce una violación de unicidad (23505) a ConflictError; cualquier otro error sigue su curso. */
async function translateUnique<T>(work: Promise<T>, mensaje: string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (pgCode(error) === "23505") throw new ConflictError(mensaje);
    throw error;
  }
}

/** Última versión de una entidad, leída en la misma consulta que la lista (sin N+1). */
interface UltimaVersion {
  version: number;
  slug: string | null;
}

function toAgentVersion(row: typeof schema.agentVersions.$inferSelect): AgentVersionRecord {
  return {
    id: row.id,
    agentId: row.agentId,
    version: row.version,
    config: parseAgentConfig(row.config),
    contentHash: row.contentHash,
    createdByMembershipId: row.createdByMembershipId,
    createdAt: row.createdAt,
  };
}

function toFlowVersion(row: typeof schema.flowVersions.$inferSelect): FlowVersionRecord {
  return {
    id: row.id,
    flowId: row.flowId,
    version: row.version,
    graph: parseFlowGraph(row.graph),
    contentHash: row.contentHash,
    createdByMembershipId: row.createdByMembershipId,
    createdAt: row.createdAt,
  };
}

/* ------------------------------------------------------------------ */
/*  Agentes                                                            */
/* ------------------------------------------------------------------ */

export class AgentRepository implements AgentRepositoryPort {
  constructor(private readonly db: Db) {}

  async create(organizationId: string, input: PublishInput) {
    const config = parseAgentConfig(input.config);
    const hash = contentHash(config);
    const membership = input.createdByMembershipId ?? null;
    return translateUnique(
      withTenant(this.db, organizationId, async (tx) => {
        const [agent] = await tx
          .insert(schema.agents)
          .values({ organizationId, name: config.nombre })
          .returning();
        if (!agent) throw new Error("INSERT de agente sin fila devuelta");
        const [version] = await tx
          .insert(schema.agentVersions)
          .values({ organizationId, agentId: agent.id, version: 1, config, contentHash: hash, createdByMembershipId: membership })
          .returning();
        if (!version) throw new Error("INSERT de versión sin fila devuelta");
        return {
          agent: toAgentRecord(agent, { version: 1, slug: config.id }),
          version: toAgentVersion(version),
        };
      }),
      `Ya existe un agente llamado "${config.nombre}"`,
    );
  }

  async publishVersion(organizationId: string, agentId: string, input: PublishInput): Promise<AgentVersionRecord> {
    const config = parseAgentConfig(input.config);
    const hash = contentHash(config);
    const membership = input.createdByMembershipId ?? null;
    return translateUnique(
      withTenant(this.db, organizationId, async (tx) => {
        // Bloquea la fila del agente: dos publicaciones simultáneas se serializan y no repiten versión.
        const [locked] = await tx
          .select({ id: schema.agents.id })
          .from(schema.agents)
          .where(and(eq(schema.agents.id, agentId), eq(schema.agents.organizationId, organizationId)))
          .for("update");
        if (!locked) throw new NotFoundError("Agente", agentId);

        const [latest] = await tx
          .select({ value: max(schema.agentVersions.version) })
          .from(schema.agentVersions)
          .where(eq(schema.agentVersions.agentId, agentId));
        const next = Number(latest?.value ?? 0) + 1;

        const [version] = await tx
          .insert(schema.agentVersions)
          .values({ organizationId, agentId, version: next, config, contentHash: hash, createdByMembershipId: membership })
          .returning();
        if (!version) throw new Error("INSERT de versión sin fila devuelta");
        await tx
          .update(schema.agents)
          .set({ name: config.nombre, updatedAt: sql`now()` })
          .where(eq(schema.agents.id, agentId));
        return toAgentVersion(version);
      }),
      `Ya existe un agente llamado "${config.nombre}"`,
    );
  }

  async getPublishedVersion(organizationId: string, agentId: string): Promise<AgentVersionRecord | null> {
    const [row] = await withTenant(this.db, organizationId, (tx) =>
      tx
        .select()
        .from(schema.agentVersions)
        .where(and(eq(schema.agentVersions.agentId, agentId), eq(schema.agentVersions.organizationId, organizationId)))
        .orderBy(desc(schema.agentVersions.version))
        .limit(1),
    );
    return row ? toAgentVersion(row) : null;
  }

  async getVersion(organizationId: string, agentId: string, version: number): Promise<AgentVersionRecord | null> {
    const [row] = await withTenant(this.db, organizationId, (tx) =>
      tx
        .select()
        .from(schema.agentVersions)
        .where(
          and(
            eq(schema.agentVersions.agentId, agentId),
            eq(schema.agentVersions.version, version),
            eq(schema.agentVersions.organizationId, organizationId),
          ),
        ),
    );
    return row ? toAgentVersion(row) : null;
  }

  async list(organizationId: string): Promise<AgentRecord[]> {
    const [agents, latest] = await withTenant(this.db, organizationId, async (tx) => [
      await tx
        .select()
        .from(schema.agents)
        .where(eq(schema.agents.organizationId, organizationId))
        .orderBy(asc(schema.agents.name)),
      await tx
        .selectDistinctOn([schema.agentVersions.agentId], {
          agentId: schema.agentVersions.agentId,
          version: schema.agentVersions.version,
          slug: sql<string | null>`${schema.agentVersions.config} ->> 'id'`,
        })
        .from(schema.agentVersions)
        .where(eq(schema.agentVersions.organizationId, organizationId))
        .orderBy(schema.agentVersions.agentId, desc(schema.agentVersions.version)),
    ] as const);
    const ultima = new Map(latest.map((r) => [r.agentId, { version: Number(r.version), slug: r.slug }]));
    return agents.map((a) => toAgentRecord(a, ultima.get(a.id) ?? null));
  }
}

function toAgentRecord(row: typeof schema.agents.$inferSelect, ultima: UltimaVersion | null): AgentRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    slug: ultima?.slug ?? null,
    status: row.status as EntityStatus,
    latestVersion: ultima?.version ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/* ------------------------------------------------------------------ */
/*  Flujos                                                             */
/* ------------------------------------------------------------------ */

export class FlowRepository implements FlowRepositoryPort {
  constructor(private readonly db: Db) {}

  async create(organizationId: string, input: PublishInput) {
    const graph = parseFlowGraph(input.config);
    const hash = contentHash(graph);
    const membership = input.createdByMembershipId ?? null;
    return translateUnique(
      withTenant(this.db, organizationId, async (tx) => {
        const [flow] = await tx.insert(schema.flows).values({ organizationId, name: graph.nombre }).returning();
        if (!flow) throw new Error("INSERT de flujo sin fila devuelta");
        const [version] = await tx
          .insert(schema.flowVersions)
          .values({ organizationId, flowId: flow.id, version: 1, graph, contentHash: hash, createdByMembershipId: membership })
          .returning();
        if (!version) throw new Error("INSERT de versión sin fila devuelta");
        return { flow: toFlowRecord(flow, { version: 1, slug: graph.id }), version: toFlowVersion(version) };
      }),
      `Ya existe un flujo llamado "${graph.nombre}"`,
    );
  }

  async publishVersion(organizationId: string, flowId: string, input: PublishInput): Promise<FlowVersionRecord> {
    const graph = parseFlowGraph(input.config);
    const hash = contentHash(graph);
    const membership = input.createdByMembershipId ?? null;
    return translateUnique(
      withTenant(this.db, organizationId, async (tx) => {
        const [locked] = await tx
          .select({ id: schema.flows.id })
          .from(schema.flows)
          .where(and(eq(schema.flows.id, flowId), eq(schema.flows.organizationId, organizationId)))
          .for("update");
        if (!locked) throw new NotFoundError("Flujo", flowId);

        const [latest] = await tx
          .select({ value: max(schema.flowVersions.version) })
          .from(schema.flowVersions)
          .where(eq(schema.flowVersions.flowId, flowId));
        const next = Number(latest?.value ?? 0) + 1;

        const [version] = await tx
          .insert(schema.flowVersions)
          .values({ organizationId, flowId, version: next, graph, contentHash: hash, createdByMembershipId: membership })
          .returning();
        if (!version) throw new Error("INSERT de versión sin fila devuelta");
        await tx
          .update(schema.flows)
          .set({ name: graph.nombre, updatedAt: sql`now()` })
          .where(eq(schema.flows.id, flowId));
        return toFlowVersion(version);
      }),
      `Ya existe un flujo llamado "${graph.nombre}"`,
    );
  }

  async getPublishedVersion(organizationId: string, flowId: string): Promise<FlowVersionRecord | null> {
    const [row] = await withTenant(this.db, organizationId, (tx) =>
      tx
        .select()
        .from(schema.flowVersions)
        .where(and(eq(schema.flowVersions.flowId, flowId), eq(schema.flowVersions.organizationId, organizationId)))
        .orderBy(desc(schema.flowVersions.version))
        .limit(1),
    );
    return row ? toFlowVersion(row) : null;
  }

  async getVersion(organizationId: string, flowId: string, version: number): Promise<FlowVersionRecord | null> {
    const [row] = await withTenant(this.db, organizationId, (tx) =>
      tx
        .select()
        .from(schema.flowVersions)
        .where(
          and(
            eq(schema.flowVersions.flowId, flowId),
            eq(schema.flowVersions.version, version),
            eq(schema.flowVersions.organizationId, organizationId),
          ),
        ),
    );
    return row ? toFlowVersion(row) : null;
  }

  async list(organizationId: string): Promise<FlowRecord[]> {
    const [flows, latest] = await withTenant(this.db, organizationId, async (tx) => [
      await tx
        .select()
        .from(schema.flows)
        .where(eq(schema.flows.organizationId, organizationId))
        .orderBy(asc(schema.flows.name)),
      await tx
        .selectDistinctOn([schema.flowVersions.flowId], {
          flowId: schema.flowVersions.flowId,
          version: schema.flowVersions.version,
          slug: sql<string | null>`${schema.flowVersions.graph} ->> 'id'`,
        })
        .from(schema.flowVersions)
        .where(eq(schema.flowVersions.organizationId, organizationId))
        .orderBy(schema.flowVersions.flowId, desc(schema.flowVersions.version)),
    ] as const);
    const ultima = new Map(latest.map((r) => [r.flowId, { version: Number(r.version), slug: r.slug }]));
    return flows.map((f) => toFlowRecord(f, ultima.get(f.id) ?? null));
  }
}

function toFlowRecord(row: typeof schema.flows.$inferSelect, ultima: UltimaVersion | null): FlowRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    slug: ultima?.slug ?? null,
    status: row.status as EntityStatus,
    latestVersion: ultima?.version ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/* ------------------------------------------------------------------ */
/*  Fuentes de herramientas                                            */
/* ------------------------------------------------------------------ */

const SOURCE_NAME_RE = /^[a-z][a-z0-9_-]{0,79}$/;

export class ToolSourceRepository implements ToolSourceRepositoryPort {
  constructor(private readonly db: Db) {}

  async saveSource(organizationId: string, input: SaveToolSourceInput): Promise<ToolSourceWithTools> {
    // Toda la validación ocurre antes de abrir la transacción: si algo falla, no se escribe nada.
    if (!SOURCE_NAME_RE.test(input.name)) {
      throw new ToolSourceNameError(input.name);
    }
    if (!(TOOL_SOURCE_KINDS as readonly string[]).includes(input.kind)) {
      throw new Error(`Tipo de fuente desconocido: ${input.kind}`);
    }
    const config = parseToolSourceConfig(input.config);
    const secretRefs = parseSecretRefs(input.secretRefs);
    const tools = parseToolDefs(input.kind, input.tools);
    const enabled = input.enabled ?? true;

    return translateUnique(
      withTenant(this.db, organizationId, async (tx) => {
        const [source] = await tx
          .insert(schema.toolSources)
          .values({ organizationId, name: input.name, kind: input.kind, config, secretRefs, enabled })
          .onConflictDoUpdate({
            target: [schema.toolSources.organizationId, schema.toolSources.name],
            set: { kind: input.kind, config, secretRefs, enabled, updatedAt: sql`now()` },
          })
          .returning();
        if (!source) throw new Error("UPSERT de fuente sin fila devuelta");

        // Reemplazo completo de las herramientas de la fuente, dentro de la misma transacción.
        await tx.delete(schema.toolDefs).where(eq(schema.toolDefs.sourceId, source.id));
        const defs =
          tools.length === 0
            ? []
            : await tx
                .insert(schema.toolDefs)
                .values(
                  tools.map((t) => ({
                    organizationId,
                    sourceId: source.id,
                    toolId: t.toolId,
                    inputSchema: t.inputSchema,
                    readOnly: t.readOnly,
                    enabled: t.enabled,
                  })),
                )
                .returning();
        return { source: toSourceRecord(source), tools: defs.map(toToolDefRecord) };
      }),
      "Una herramienta de esta fuente ya está publicada por otra fuente de la organización",
    );
  }

  async getSource(organizationId: string, name: string): Promise<ToolSourceWithTools | null> {
    const [source] = await withTenant(this.db, organizationId, (tx) =>
      tx
        .select()
        .from(schema.toolSources)
        .where(and(eq(schema.toolSources.organizationId, organizationId), eq(schema.toolSources.name, name))),
    );
    if (!source) return null;
    const tools = await this.toolsOf(organizationId, [source.id]);
    return { source: toSourceRecord(source), tools: tools.get(source.id) ?? [] };
  }

  async list(organizationId: string): Promise<ToolSourceWithTools[]> {
    const sources = await withTenant(this.db, organizationId, (tx) =>
      tx
        .select()
        .from(schema.toolSources)
        .where(eq(schema.toolSources.organizationId, organizationId))
        .orderBy(asc(schema.toolSources.name)),
    );
    const tools = await this.toolsOf(
      organizationId,
      sources.map((s) => s.id),
    );
    return sources.map((s) => ({ source: toSourceRecord(s), tools: tools.get(s.id) ?? [] }));
  }

  private async toolsOf(organizationId: string, sourceIds: string[]): Promise<Map<string, ToolDefRecord[]>> {
    const byId = new Map<string, ToolDefRecord[]>();
    if (sourceIds.length === 0) return byId;
    const rows = await withTenant(this.db, organizationId, (tx) =>
      tx
        .select()
        .from(schema.toolDefs)
        .where(and(eq(schema.toolDefs.organizationId, organizationId), inArray(schema.toolDefs.sourceId, sourceIds)))
        .orderBy(asc(schema.toolDefs.toolId)),
    );
    for (const row of rows) {
      const list = byId.get(row.sourceId) ?? [];
      list.push(toToolDefRecord(row));
      byId.set(row.sourceId, list);
    }
    return byId;
  }
}

/** Nombre de fuente fuera de formato (minúsculas, dígitos, guion y guion bajo; empieza por letra). */
export class ToolSourceNameError extends Error {
  constructor(name: string) {
    super(`Nombre de fuente no válido: "${name}". Usa minúsculas, dígitos, guion o guion bajo, y empieza por letra`);
    this.name = "ToolSourceNameError";
  }
}

function toSourceRecord(row: typeof schema.toolSources.$inferSelect): ToolSourceRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    kind: row.kind as ToolSourceKind,
    config: row.config as Record<string, unknown>,
    secretRefs: parseSecretRefs(row.secretRefs),
    enabled: row.enabled,
    updatedAt: row.updatedAt,
  };
}

function toToolDefRecord(row: typeof schema.toolDefs.$inferSelect): ToolDefRecord {
  return {
    id: row.id,
    sourceId: row.sourceId,
    toolId: row.toolId,
    inputSchema: row.inputSchema as JsonSchemaNode,
    readOnly: row.readOnly,
    enabled: row.enabled,
  };
}

/* ------------------------------------------------------------------ */
/*  Unidad de trabajo                                                  */
/* ------------------------------------------------------------------ */

/**
 * Unidad de trabajo de `aplicar`: una transacción de Drizzle con el contexto de la organización
 * (`setTenant`: RLS activo, rol de aplicación) y los tres repositorios ligados a ella. Cada
 * repositorio llama a `withTenant`, que reutiliza la transacción que recibe: todo lo escrito en
 * `fn` se confirma o se revierte junto. Si `fn` lanza, la transacción entera se deshace.
 */
export class AgentesUnitOfWork implements UnidadAgentes {
  constructor(private readonly db: Db) {}

  ejecutar<T>(organizationId: string, fn: (deps: AgentesAdminDeps) => Promise<T>): Promise<T> {
    return this.db.transaction((tx) => {
      const conexion = tx as unknown as Db;
      return withTenant(conexion, organizationId, () =>
        fn({
          agents: new AgentRepository(conexion),
          flows: new FlowRepository(conexion),
          tools: new ToolSourceRepository(conexion),
        }),
      );
    });
  }
}
