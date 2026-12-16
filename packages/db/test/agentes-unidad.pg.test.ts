import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import {
  aplicarConfiguracion,
  AgentesAdminError,
  type AgentesAdminDeps,
  type UnidadAgentes,
} from "@agency/core";
import { AgentesUnitOfWork, AgentRepository, FlowRepository, NotFoundError, ToolSourceRepository } from "../src/agents-repo";
import * as schema from "../src/schema";
import { createPgTestDatabase, describePg, type PgTestDatabase } from "./pg-helpers";

/*
 * `aplicar` como unidad de trabajo sobre Postgres real (RLS activo). Cada fichero *.pg.test.ts usa
 * su propia base temporal, creada y borrada aquí; la base de desarrollo no se toca.
 */

function agente(id: string, nombre: string, instrucciones: string) {
  return {
    id,
    nombre,
    modelo: { conexionId: "openrouter", rol: "generator", nombreModelo: "modelo-de-prueba" },
    instrucciones,
    fuentes: [],
    herramientas: [],
    salida: [{ tipo: "si_no", nombre: "resuelto", descripcion: "", requerido: true }],
    maxPasos: 2,
    timeoutLlamadaMs: 5000,
  };
}

/** Documento de tres agentes: el tercero (redactor) es el que se hace fallar. */
function documento(instruccion = "Instrucción inicial: {{entrada.texto}}") {
  return {
    agentes: [
      agente("recepcionista", "Recepcionista", instruccion),
      agente("resolvedor", "Resolvedor", instruccion),
      agente("redactor", "Redactor", instruccion),
    ],
    flujos: [],
    fuentes: [],
  };
}

/** Unidad que falla la n-ésima escritura de agentes dentro de la transacción (la inyección de fallo). */
function conFalloEnEscritura(base: UnidadAgentes, n: number): UnidadAgentes {
  return {
    ejecutar: (org, fn) =>
      base.ejecutar(org, (deps) => {
        let cuenta = 0;
        const contar = () => {
          cuenta += 1;
          if (cuenta === n) throw new Error(`fallo inyectado en la escritura ${n}`);
        };
        return fn({
          ...deps,
          agents: {
            create: async (o, input) => {
              contar();
              return deps.agents.create(o, input);
            },
            publishVersion: async (o, id, input) => {
              contar();
              return deps.agents.publishVersion(o, id, input);
            },
            getPublishedVersion: (o, id) => deps.agents.getPublishedVersion(o, id),
            list: (o) => deps.agents.list(o),
          },
        });
      }),
  };
}

describePg("aplicar como unidad de trabajo sobre Postgres real", () => {
  let pgt: PgTestDatabase;
  let orgA: string;
  let orgB: string;

  beforeAll(async () => {
    pgt = await createPgTestDatabase();
    orgA = randomUUID();
    orgB = randomUUID();
    await pgt.client.db.insert(schema.organizations).values([
      { id: orgA, name: "Org A", timezone: "Europe/Madrid" },
      { id: orgB, name: "Org B", timezone: "Europe/Madrid" },
    ]);
  }, 120_000);

  afterAll(async () => {
    await pgt?.dispose();
  });

  const depsDe = (): AgentesAdminDeps => {
    const db = pgt.client.db;
    return {
      agents: new AgentRepository(db),
      flows: new FlowRepository(db),
      tools: new ToolSourceRepository(db),
      unidad: new AgentesUnitOfWork(db),
    };
  };

  /** Recuento de filas de la organización en las tablas que escribe `aplicar`. */
  async function contar(org: string) {
    const db = pgt.client.db;
    const agentes = await db.select().from(schema.agents).where(eq(schema.agents.organizationId, org));
    const versiones = await db.select().from(schema.agentVersions).where(eq(schema.agentVersions.organizationId, org));
    const flujos = await db.select().from(schema.flows).where(eq(schema.flows.organizationId, org));
    const fuentes = await db.select().from(schema.toolSources).where(eq(schema.toolSources.organizationId, org));
    return { agentes: agentes.length, versiones: versiones.length, flujos: flujos.length, fuentes: fuentes.length };
  }

  const VACIO = { agentes: 0, versiones: 0, flujos: 0, fuentes: 0 };

  it("un fallo en el tercer elemento no deja nada escrito en la organización", async () => {
    expect(await contar(orgA)).toEqual(VACIO);
    const deps = { ...depsDe(), unidad: conFalloEnEscritura(new AgentesUnitOfWork(pgt.client.db), 3) };

    const error = await aplicarConfiguracion(orgA, documento(), deps, { modo: "aplicar" }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AgentesAdminError);
    expect((error as AgentesAdminError).codigo).toBe("APLICACION_FALLIDA");
    const problema = ((error as AgentesAdminError).detalles as Array<{ detalles: { id: string } }>)[0];
    expect(problema?.detalles.id).toBe("redactor");
    expect(await contar(orgA)).toEqual(VACIO);
  });

  it("un fallo en el tercer elemento al publicar versiones nuevas no crea ninguna versión", async () => {
    await aplicarConfiguracion(orgA, documento(), depsDe(), { modo: "aplicar" });
    expect(await contar(orgA)).toEqual({ ...VACIO, agentes: 3, versiones: 3 });

    const deps = { ...depsDe(), unidad: conFalloEnEscritura(new AgentesUnitOfWork(pgt.client.db), 3) };
    const error = await aplicarConfiguracion(orgA, documento("Instrucción cambiada: {{entrada.texto}}"), deps, { modo: "aplicar" }).catch(
      (e: unknown) => e,
    );

    expect((error as AgentesAdminError).codigo).toBe("APLICACION_FALLIDA");
    expect(await contar(orgA)).toEqual({ ...VACIO, agentes: 3, versiones: 3 });
    const versiones = await pgt.client.db.select().from(schema.agentVersions).where(eq(schema.agentVersions.organizationId, orgA));
    expect(versiones.every((v) => v.version === 1)).toBe(true);
  });

  it("aplicar dos veces el mismo documento no crea versiones nuevas", async () => {
    const doc = { ...documento("Idempotente: {{entrada.texto}}"), fuentes: [{ name: "docs", kind: "mcp", config: { transporte: "http", url: "https://docs.example.test/mcp" } }] };
    const primera = await aplicarConfiguracion(orgB, doc, depsDe(), { modo: "aplicar" });
    expect(primera.ejecutado).toBe(true);
    const tras = await contar(orgB);
    expect(tras).toEqual({ ...VACIO, agentes: 3, versiones: 3, fuentes: 1 });

    const segunda = await aplicarConfiguracion(orgB, doc, depsDe(), { modo: "aplicar" });
    expect(segunda.acciones.every((a) => a.accion === "sin_cambios")).toBe(true);
    expect(await contar(orgB)).toEqual(tras);
  });

  it("la organización B no ve ni modifica los agentes de la organización A", async () => {
    // Org A ya tiene agentes (de la prueba de versiones). Org B aplica el mismo documento: crea los suyos.
    const doc = documento("Aislamiento: {{entrada.texto}}");
    const enB = await aplicarConfiguracion(orgB, doc, depsDe(), { modo: "aplicar" });
    expect(enB.ejecutado).toBe(true);

    const deps = depsDe();
    const listaA = await deps.agents.list(orgA);
    const listaB = await deps.agents.list(orgB);
    expect(listaA.every((a) => a.organizationId === orgA)).toBe(true);
    expect(listaB.every((a) => a.organizationId === orgB)).toBe(true);

    const agenteDeA = listaA.find((a) => a.slug === "redactor");
    expect(agenteDeA).toBeTruthy();
    // Dentro de una unidad de la organización B, publicar sobre un agente de A no encuentra nada.
    const intento = depsDe().unidad!.ejecutar(orgB, (d) =>
      d.agents.publishVersion(orgB, agenteDeA!.id, { config: { ...doc.agentes[2] } }),
    );
    await expect(intento).rejects.toBeInstanceOf(NotFoundError);
    expect((await contar(orgA)).versiones).toBe(3);
  });
});
