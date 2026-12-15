import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { expect, it, describe } from "vitest";
import type { AgentDefinition, FlowDefinition } from "@agency/contracts";
import {
  AgentRepository,
  ConfigValidationError,
  ConflictError,
  contentHash,
  FlowRepository,
  NotFoundError,
  ToolSourceRepository,
  ToolSourceNameError,
  type Db,
} from "../src";
import * as schema from "../src/schema";
import { withTenant } from "../src/connection";

/*
 * Suite de contrato de los repositorios de agentes, flujos y fuentes de herramientas. Se ejecuta
 * contra PGlite (siempre) y contra Postgres real (*.pg.test.ts), con RLS activo en ambos casos.
 */

export interface AgentsHarness {
  db: Db;
  /** Crea dos organizaciones con id conocido. */
  seedOrgs(): Promise<{ orgA: string; orgB: string }>;
}

function agente(nombre = "Asistente de pedidos", overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    id: "asistente_pedidos",
    nombre,
    modelo: { conexionId: "openrouter", rol: "generator", nombreModelo: "modelo-de-prueba" },
    instrucciones: "Responde con datos del pedido: {{entrada.texto}}",
    fuentes: [],
    herramientas: ["mcp.pedidos.buscar_pedido"],
    salida: [{ tipo: "si_no", nombre: "resuelto", descripcion: "", requerido: true }],
    maxPasos: 3,
    timeoutLlamadaMs: 10_000,
    ...overrides,
  } as AgentDefinition;
}

function flujo(nombre = "Atención general", id = "atencion_general"): FlowDefinition {
  return {
    id,
    nombre,
    entrada: "clasificar",
    nodos: [
      { id: "clasificar", agenteId: "asistente_pedidos", final: false },
      { id: "responder", agenteId: "asistente_pedidos", final: true },
    ],
    aristas: [{ desde: "clasificar", hacia: "responder" }],
    presupuestoMs: 20_000,
  };
}

/** Mensajes de toda la cadena de causas (Drizzle envuelve el error de la base). */
function errorChain(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  while (current instanceof Error) {
    parts.push(current.message);
    current = (current as Error & { cause?: unknown }).cause;
  }
  return parts.join(" | ");
}

async function expectDbError(work: Promise<unknown>, patron: RegExp): Promise<void> {
  let error: unknown;
  try {
    await work;
  } catch (e) {
    error = e;
  }
  expect(error, "la operación debía fallar").toBeDefined();
  expect(errorChain(error)).toMatch(patron);
}

const TOOL_BUSCAR = {
  toolId: "mcp.pedidos.buscar_pedido",
  inputSchema: { type: "object", properties: { numero: { type: "string", maxLength: 20 } }, required: ["numero"] },
  readOnly: true,
};

export function agentsRepoContract(open: () => Promise<{ harness: AgentsHarness; close: () => Promise<void> }>) {
  describe("repositorios de agentes, flujos y fuentes (contrato)", () => {
    let harness: AgentsHarness;
    let close: () => Promise<void>;
    let orgA: string;
    let orgB: string;

    // Un solo arranque por bloque: las pruebas comparten base, así que cada una usa nombres propios.
    it("setup", async () => {
      const opened = await open();
      harness = opened.harness;
      close = opened.close;
      ({ orgA, orgB } = await harness.seedOrgs());
    }, 120_000);

    it("hash de contenido determinista: no depende del orden de las claves", () => {
      expect(contentHash({ a: 1, b: { x: true, y: [1, 2] } })).toBe(contentHash({ b: { y: [1, 2], x: true }, a: 1 }));
      expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: 2 }));
    });

    it("crea un agente con su versión 1 y la lee como versión publicada", async () => {
      const repo = new AgentRepository(harness.db);
      const { agent, version } = await repo.create(orgA, { config: agente("Pedidos A1") });
      expect(agent.latestVersion).toBe(1);
      expect(version.version).toBe(1);
      const published = await repo.getPublishedVersion(orgA, agent.id);
      expect(published?.config.nombre).toBe("Pedidos A1");
      expect(published?.contentHash).toBe(contentHash(published?.config));
    });

    it("rechaza una configuración de agente inválida y no escribe nada", async () => {
      const repo = new AgentRepository(harness.db);
      const before = (await repo.list(orgA)).length;
      await expect(repo.create(orgA, { config: agente("Malo", { maxPasos: 9 }) })).rejects.toBeInstanceOf(ConfigValidationError);
      await expect(repo.create(orgA, { config: { nombre: "Sin forma" } })).rejects.toBeInstanceOf(ConfigValidationError);
      expect((await repo.list(orgA)).length).toBe(before);
    });

    it("publica versiones consecutivas y mantiene la versión anterior intacta", async () => {
      const repo = new AgentRepository(harness.db);
      const { agent } = await repo.create(orgA, { config: agente("Pedidos A2") });
      const v2 = await repo.publishVersion(orgA, agent.id, { config: agente("Pedidos A2", { maxPasos: 4 }) });
      const v3 = await repo.publishVersion(orgA, agent.id, { config: agente("Pedidos A2 bis") });
      expect([v2.version, v3.version]).toEqual([2, 3]);
      expect((await repo.getVersion(orgA, agent.id, 2))?.config.maxPasos).toBe(4);
      expect((await repo.getPublishedVersion(orgA, agent.id))?.version).toBe(3);
      const listed = (await repo.list(orgA)).find((a) => a.id === agent.id);
      expect(listed?.latestVersion).toBe(3);
      expect(listed?.name).toBe("Pedidos A2 bis");
    });

    it("publicaciones simultáneas del mismo agente producen versiones consecutivas sin repetir número", async () => {
      const repo = new AgentRepository(harness.db);
      const { agent } = await repo.create(orgA, { config: agente("Pedidos concurrentes") });
      const publicadas = await Promise.all(
        [1, 2, 3, 4, 5].map((i) => repo.publishVersion(orgA, agent.id, { config: agente("Pedidos concurrentes", { maxPasos: i }) })),
      );
      expect(publicadas.map((v) => v.version).sort((x, y) => x - y)).toEqual([2, 3, 4, 5, 6]);
      expect((await repo.getPublishedVersion(orgA, agent.id))?.version).toBe(6);
    });

    it("una versión publicada no se puede modificar ni borrar, ni siquiera con la conexión de servicio", async () => {
      const repo = new AgentRepository(harness.db);
      const { agent } = await repo.create(orgA, { config: agente("Pedidos A3") });
      await expectDbError(
        harness.db.execute(sql`update agent_versions set content_hash = 'x' where agent_id = ${agent.id}`),
        /inmutable/,
      );
      await expectDbError(harness.db.execute(sql`delete from agent_versions where agent_id = ${agent.id}`), /inmutable/);
      expect((await repo.getPublishedVersion(orgA, agent.id))?.version).toBe(1);
    });

    it("aislamiento: la organización B no ve ni publica sobre los agentes de A", async () => {
      const repo = new AgentRepository(harness.db);
      const { agent } = await repo.create(orgA, { config: agente("Privado de A") });
      expect((await repo.list(orgB)).some((a) => a.id === agent.id)).toBe(false);
      expect(await repo.getPublishedVersion(orgB, agent.id)).toBeNull();
      await expect(repo.publishVersion(orgB, agent.id, { config: agente("Intruso") })).rejects.toBeInstanceOf(NotFoundError);
    });

    it("RLS: una transacción de la organización B no lee ni escribe filas de A", async () => {
      const repo = new AgentRepository(harness.db);
      const { agent } = await repo.create(orgA, { config: agente("Solo para A") });
      const visto = await withTenant(harness.db, orgB, (tx) =>
        tx.select().from(schema.agents).where(eq(schema.agents.id, agent.id)),
      );
      expect(visto).toHaveLength(0);
      await expectDbError(
        withTenant(harness.db, orgB, (tx) =>
          tx.insert(schema.agentVersions).values({
            organizationId: orgA,
            agentId: agent.id,
            version: 99,
            config: {},
            contentHash: "x",
          }),
        ),
        /row-level security|violates/,
      );
    });

    it("el nombre de agente es único por organización, pero puede repetirse entre organizaciones", async () => {
      const repo = new AgentRepository(harness.db);
      await repo.create(orgA, { config: agente("Repetido") });
      await expect(repo.create(orgA, { config: agente("Repetido") })).rejects.toBeInstanceOf(ConflictError);
      await expect(repo.create(orgB, { config: agente("Repetido") })).resolves.toBeDefined();
    });

    it("flujos: crea, publica versiones y valida el grafo antes de escribir", async () => {
      const repo = new FlowRepository(harness.db);
      const { flow, version } = await repo.create(orgA, { config: flujo("Flujo F1") });
      expect(version.version).toBe(1);
      const v2 = await repo.publishVersion(orgA, flow.id, { config: flujo("Flujo F1") });
      expect(v2.version).toBe(2);
      expect((await repo.getVersion(orgA, flow.id, 1))?.graph.nodos).toHaveLength(2);
      await expect(repo.create(orgA, { config: { ...flujo("Malo"), presupuestoMs: 10 } })).rejects.toBeInstanceOf(
        ConfigValidationError,
      );
      await expect(repo.publishVersion(orgB, flow.id, { config: flujo() })).rejects.toBeInstanceOf(NotFoundError);
    });

    it("fuentes: guarda herramientas y reemplaza el conjunto completo de forma atómica", async () => {
      const repo = new ToolSourceRepository(harness.db);
      const saved = await repo.saveSource(orgA, {
        name: "pedidos_mcp",
        kind: "mcp",
        config: { transporte: "http", url: "https://mcp.example.test/pedidos" },
        secretRefs: [{ campo: "token", secreto: "mcp_pedidos_token" }],
        tools: [TOOL_BUSCAR],
      });
      expect(saved.tools.map((t) => t.toolId)).toEqual(["mcp.pedidos.buscar_pedido"]);

      // Reemplazo: la herramienta anterior desaparece y se añade otra.
      const replaced = await repo.saveSource(orgA, {
        name: "pedidos_mcp",
        kind: "mcp",
        config: { transporte: "http", url: "https://mcp.example.test/pedidos" },
        tools: [{ ...TOOL_BUSCAR, toolId: "mcp.pedidos.estado_envio" }],
      });
      expect(replaced.tools.map((t) => t.toolId)).toEqual(["mcp.pedidos.estado_envio"]);
      expect(replaced.source.id).toBe(saved.source.id);

      const loaded = await repo.getSource(orgA, "pedidos_mcp");
      expect(loaded?.tools.map((t) => t.toolId)).toEqual(["mcp.pedidos.estado_envio"]);
    });

    it("fuentes: un id de herramienta que no corresponde al tipo de fuente se rechaza sin tocar lo guardado", async () => {
      const repo = new ToolSourceRepository(harness.db);
      await repo.saveSource(orgA, { name: "ventas_db", kind: "base_datos", config: { tablas: ["pedidos"] }, tools: [] });
      await expect(
        repo.saveSource(orgA, {
          name: "ventas_db",
          kind: "base_datos",
          config: { tablas: ["pedidos"] },
          tools: [{ ...TOOL_BUSCAR, toolId: "mcp.no_encaja" }],
        }),
      ).rejects.toBeInstanceOf(ConfigValidationError);
      const loaded = await repo.getSource(orgA, "ventas_db");
      expect(loaded?.tools).toHaveLength(0);
    });

    it("fuentes: rechaza secretos en la configuración", async () => {
      const repo = new ToolSourceRepository(harness.db);
      const casos: Array<Record<string, unknown>> = [
        { url: "https://api.example.test", apiKey: "valor-real-123" },
        { headers: { Authorization: "Bearer abcdefghijklmnop" } },
        { cadena: "postgres://lector:clave-real@db.example.test/ventas" },
        { conexion: { host: "db.example.test" } },
        { ajustes: { modelo: "sk-abcdefghijklmnopqrstuv" } },
      ];
      for (const config of casos) {
        await expect(
          repo.saveSource(orgA, { name: `fuente_secreta_${randomUUID().slice(0, 6)}`, kind: "http", config, tools: [] }),
        ).rejects.toBeInstanceOf(ConfigValidationError);
      }
    });

    it("fuentes: el nombre de fuente debe tener formato válido", async () => {
      const repo = new ToolSourceRepository(harness.db);
      await expect(repo.saveSource(orgA, { name: "Mayusculas", kind: "http", config: {}, tools: [] })).rejects.toBeInstanceOf(
        ToolSourceNameError,
      );
    });

    it("fuentes: una herramienta ya publicada por otra fuente de la organización provoca conflicto", async () => {
      const repo = new ToolSourceRepository(harness.db);
      await repo.saveSource(orgB, { name: "primera", kind: "mcp", config: {}, tools: [TOOL_BUSCAR] });
      await expect(repo.saveSource(orgB, { name: "segunda", kind: "mcp", config: {}, tools: [TOOL_BUSCAR] })).rejects.toBeInstanceOf(
        ConflictError,
      );
      // La organización A puede publicar el mismo id: la unicidad es por organización.
      await expect(repo.saveSource(orgA, { name: "primera", kind: "mcp", config: {}, tools: [TOOL_BUSCAR] })).resolves.toBeDefined();
    });

    it("fuentes: la organización B no ve las fuentes de A", async () => {
      const repo = new ToolSourceRepository(harness.db);
      expect((await repo.list(orgB)).every((s) => s.source.organizationId === orgB)).toBe(true);
      expect(await repo.getSource(orgB, "pedidos_mcp")).toBeNull();
    });

    it("las referencias a secretos se guardan por nombre y no contienen valores", async () => {
      const row = await harness.db.select().from(schema.toolSources);
      const serialized = JSON.stringify(row);
      expect(serialized).not.toMatch(/valor-real|clave-real|Bearer |sk-abc/);
    });

    it("slug: es el config.id de la versión publicada más reciente y cambia al publicar otro id", async () => {
      const repo = new AgentRepository(harness.db);
      const { agent } = await repo.create(orgA, { config: agente("Slug A1", { id: "slug_a_v1" }) });
      expect(agent.slug).toBe("slug_a_v1");
      expect((await repo.list(orgA)).find((a) => a.id === agent.id)?.slug).toBe("slug_a_v1");

      await repo.publishVersion(orgA, agent.id, { config: agente("Slug A1", { id: "slug_a_v2" }) });
      const listed = (await repo.list(orgA)).find((a) => a.id === agent.id);
      expect(listed?.slug).toBe("slug_a_v2");
      expect(listed?.latestVersion).toBe(2);
      expect((await repo.getPublishedVersion(orgA, agent.id))?.config.id).toBe("slug_a_v2");
      // La versión anterior conserva su id: el slug sigue a la última versión, no a la primera.
      expect((await repo.getVersion(orgA, agent.id, 1))?.config.id).toBe("slug_a_v1");
    });

    it("slug: un agente sin versiones publicadas tiene slug y versión null", async () => {
      const repo = new AgentRepository(harness.db);
      const [row] = await withTenant(harness.db, orgA, (tx) =>
        tx.insert(schema.agents).values({ organizationId: orgA, name: "Agente sin versiones" }).returning(),
      );
      expect(row).toBeDefined();
      const listed = (await repo.list(orgA)).find((a) => a.id === row?.id);
      expect(listed?.slug).toBeNull();
      expect(listed?.latestVersion).toBeNull();
      expect(await repo.getPublishedVersion(orgA, row?.id ?? "")).toBeNull();
    });

    it("slug de flujos: config.id de la última versión, null sin versiones y cambia al publicar otro id", async () => {
      const repo = new FlowRepository(harness.db);
      const { flow } = await repo.create(orgA, { config: flujo("Slug F1", "slug_f_v1") });
      expect(flow.slug).toBe("slug_f_v1");
      await repo.publishVersion(orgA, flow.id, { config: flujo("Slug F1", "slug_f_v2") });
      const listed = (await repo.list(orgA)).find((f) => f.id === flow.id);
      expect(listed?.slug).toBe("slug_f_v2");
      expect(listed?.latestVersion).toBe(2);

      const [vacio] = await withTenant(harness.db, orgA, (tx) =>
        tx.insert(schema.flows).values({ organizationId: orgA, name: "Flujo sin versiones" }).returning(),
      );
      const sinVersion = (await repo.list(orgA)).find((f) => f.id === vacio?.id);
      expect(sinVersion?.slug).toBeNull();
      expect(sinVersion?.latestVersion).toBeNull();
    });

    it("cierra la base", async () => {
      await close();
    });
  });
}
