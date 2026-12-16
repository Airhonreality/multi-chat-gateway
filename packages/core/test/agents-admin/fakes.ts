import { vi } from "vitest";
import type { AgentDefinition, FlowDefinition, JsonSchemaNode } from "@agency/contracts";
import type {
  AgentesAdminDeps,
  UnidadAgentes,
  AgenteRegistro,
  AgenteVersionRegistro,
  FlujoRegistro,
  FlujoVersionRegistro,
  FuenteConHerramientas,
  HerramientaDescubierta,
  HerramientaFuenteRegistro,
  McpDiscoveryPort,
} from "../../src/agents-admin/ports";
import { contentHash } from "../../src/agents-admin/hash";

/*
 * Fakes en memoria de los puertos de administración de agentes. Cada método es un vi.fn, así las
 * pruebas de dry-run y de fallos pueden comprobar que nada se escribió.
 */

export const ORG = "org-1";

export function fakeAgentes() {
  const agentes = new Map<string, { registro: AgenteRegistro; versiones: AgenteVersionRegistro[] }>();
  let seq = 0;

  const repo = {
    agentes,
    create: vi.fn(async (_org: string, input: { config: unknown; createdByMembershipId?: string | null }) => {
      const config = input.config as AgentDefinition;
      seq += 1;
      const registro: AgenteRegistro = { id: `ag-${seq}`, slug: config.id, name: config.nombre, latestVersion: 1 };
      const version: AgenteVersionRegistro = {
        id: `agv-${seq}-1`,
        agentId: registro.id,
        version: 1,
        config,
        contentHash: contentHash(config),
      };
      agentes.set(registro.id, { registro, versiones: [version] });
      return { agent: registro, version };
    }),
    publishVersion: vi.fn(async (_org: string, agentId: string, input: { config: unknown }) => {
      const entrada = agentes.get(agentId);
      if (!entrada) throw new Error(`agente inexistente ${agentId}`);
      const config = input.config as AgentDefinition;
      const numero = entrada.versiones.length + 1;
      const version: AgenteVersionRegistro = {
        id: `agv-${agentId}-${numero}`,
        agentId,
        version: numero,
        config,
        contentHash: contentHash(config),
      };
      entrada.versiones.push(version);
      entrada.registro.latestVersion = numero;
      return version;
    }),
    getPublishedVersion: vi.fn(async (_org: string, agentId: string) => {
      const entrada = agentes.get(agentId);
      return entrada?.versiones.at(-1) ?? null;
    }),
    list: vi.fn(async () => [...agentes.values()].map((e) => ({ ...e.registro }))),
  };

  /** Agente con registro pero sin ninguna versión publicada. */
  function sembrarSinVersion(slug: string, nombre: string): void {
    seq += 1;
    agentes.set(`ag-${seq}`, {
      registro: { id: `ag-${seq}`, slug, name: nombre, latestVersion: null },
      versiones: [],
    });
  }

  return { repo, sembrarSinVersion };
}

export function fakeFlujos() {
  const flujos = new Map<string, { registro: FlujoRegistro; versiones: FlujoVersionRegistro[] }>();
  let seq = 0;

  const repo = {
    flujos,
    create: vi.fn(async (_org: string, input: { config: unknown; createdByMembershipId?: string | null }) => {
      const graph = input.config as FlowDefinition;
      seq += 1;
      const registro: FlujoRegistro = { id: `fl-${seq}`, slug: graph.id, name: graph.nombre, latestVersion: 1 };
      const version: FlujoVersionRegistro = {
        id: `flv-${seq}-1`,
        flowId: registro.id,
        version: 1,
        graph,
        contentHash: contentHash(graph),
      };
      flujos.set(registro.id, { registro, versiones: [version] });
      return { flow: registro, version };
    }),
    publishVersion: vi.fn(async (_org: string, flowId: string, input: { config: unknown }) => {
      const entrada = flujos.get(flowId);
      if (!entrada) throw new Error(`flujo inexistente ${flowId}`);
      const graph = input.config as FlowDefinition;
      const numero = entrada.versiones.length + 1;
      const version: FlujoVersionRegistro = {
        id: `flv-${flowId}-${numero}`,
        flowId,
        version: numero,
        graph,
        contentHash: contentHash(graph),
      };
      entrada.versiones.push(version);
      entrada.registro.latestVersion = numero;
      return version;
    }),
    getPublishedVersion: vi.fn(async (_org: string, flowId: string) => flujos.get(flowId)?.versiones.at(-1) ?? null),
    list: vi.fn(async () => [...flujos.values()].map((e) => ({ ...e.registro }))),
  };
  return { repo };
}

/**
 * Fuentes en memoria. Como la base real, `saveSource` sustituye las herramientas y, si no recibe
 * `secretRefs`, deja las referencias a secretos vacías.
 */
export function fakeFuentes() {
  const fuentes = new Map<string, FuenteConHerramientas>();
  let seq = 0;

  const repo = {
    fuentes,
    saveSource: vi.fn(async (_org: string, input: { name: string; kind: "mcp" | "base_datos" | "http"; config: unknown; secretRefs?: unknown; enabled?: boolean; tools: unknown[] }) => {
      const previa = fuentes.get(input.name);
      const id = previa?.source.id ?? `fu-${++seq}`;
      const tools: HerramientaFuenteRegistro[] = input.tools.map((raw, i) => {
        const t = raw as { toolId: string; inputSchema: JsonSchemaNode; readOnly: boolean; enabled?: boolean };
        return { id: `${id}-${i}`, toolId: t.toolId, inputSchema: t.inputSchema, readOnly: t.readOnly, enabled: t.enabled ?? true };
      });
      const guardada: FuenteConHerramientas = {
        source: {
          id,
          name: input.name,
          kind: input.kind,
          config: input.config as Record<string, unknown>,
          secretRefs: (input.secretRefs ?? []) as unknown[],
          enabled: input.enabled ?? true,
        },
        tools,
      };
      fuentes.set(input.name, guardada);
      return guardada;
    }),
    getSource: vi.fn(async (_org: string, name: string) => fuentes.get(name) ?? null),
    list: vi.fn(async () => [...fuentes.values()]),
  };
  return { repo };
}

/** Descubrimiento falso: devuelve el listado configurado, o falla si `falla` es true. */
export function fakeDescubrimiento(listado: HerramientaDescubierta[] = [], falla = false) {
  const descubrir = vi.fn(async () => {
    if (falla) throw new Error("conexión rechazada con token sk-secreto");
    return listado;
  });
  const port: McpDiscoveryPort = { descubrir };
  return { port, descubrir };
}

export interface Entorno {
  deps: AgentesAdminDeps & { discovery: McpDiscoveryPort };
  agentes: ReturnType<typeof fakeAgentes>;
  flujos: ReturnType<typeof fakeFlujos>;
  fuentes: ReturnType<typeof fakeFuentes>;
  descubrir: ReturnType<typeof vi.fn>;
}

export function entorno(listado: HerramientaDescubierta[] = [], falla = false): Entorno {
  const agentes = fakeAgentes();
  const flujos = fakeFlujos();
  const fuentes = fakeFuentes();
  const descubrimiento = fakeDescubrimiento(listado, falla);
  return {
    deps: { agents: agentes.repo, flows: flujos.repo, tools: fuentes.repo, discovery: descubrimiento.port },
    agentes,
    flujos,
    fuentes,
    descubrir: descubrimiento.descubrir,
  };
}

/** Número total de escrituras hechas en los fakes. Sirve para comprobar que dry-run no escribe. */
export function escrituras(e: Entorno): number {
  const cuenta = (fn: { mock: { calls: unknown[] } }) => fn.mock.calls.length;
  return (
    cuenta(e.agentes.repo.create) +
    cuenta(e.agentes.repo.publishVersion) +
    cuenta(e.flujos.repo.create) +
    cuenta(e.flujos.repo.publishVersion) +
    cuenta(e.fuentes.repo.saveSource)
  );
}

/**
 * Unidad de trabajo falsa con reversión: si `fn` lanza, restaura el estado en memoria de los fakes
 * (como haría la transacción). `envolver` permite inyectar un fallo en los puertos que recibe `fn`.
 * Los vi.fn conservan su historial de llamadas.
 */
export function fakeUnidad(e: Entorno, envolver: (deps: Entorno["deps"]) => Entorno["deps"] = (d) => d): UnidadAgentes {
  return {
    ejecutar: async (_org, fn) => {
      const antes = {
        agentes: structuredClone([...e.agentes.repo.agentes]),
        flujos: structuredClone([...e.flujos.repo.flujos]),
        fuentes: structuredClone([...e.fuentes.repo.fuentes]),
      };
      try {
        return await fn(envolver(e.deps));
      } catch (error) {
        e.agentes.repo.agentes.clear();
        for (const [k, v] of antes.agentes) e.agentes.repo.agentes.set(k, v);
        e.flujos.repo.flujos.clear();
        for (const [k, v] of antes.flujos) e.flujos.repo.flujos.set(k, v);
        e.fuentes.repo.fuentes.clear();
        for (const [k, v] of antes.fuentes) e.fuentes.repo.fuentes.set(k, v);
        throw error;
      }
    },
  };
}
