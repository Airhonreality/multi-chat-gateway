import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { searchContacts } from "@agency/core";
import { buildVolumeContacts, percentile, VOLUME_QUERIES } from "@agency/core/test/crm-volume-data";
import { type DbClient } from "../src/connection";
import { createRepositories } from "../src/repositories";
import * as schema from "../src/schema";
import { openMigrated } from "./helpers";

/**
 * Latencia de la búsqueda global con 10.000 contactos en Drizzle + PGlite con RLS (E11).
 * Método: se siembran 10.000 contactos con inserciones por lotes de 1.000 (conexión de servicio,
 * fuera del cronómetro). Después, 400 búsquedas (8 textos distintos, en rotación) con
 * performance.now() sobre el caso de uso searchContacts, que pasa por withTenant (rol app_user,
 * RLS activo). Límite 20. Criterio: p95 < 200 ms.
 */
const N = 10_000;
const ROUNDS = 50;

describe("E11: búsqueda global con 10.000 contactos (Drizzle, PGlite con RLS)", () => {
  let client: DbClient;
  let orgId: string;
  let stages: Array<{ id: string; organizationId: string; name: string; position: number; kind: "lead" | "quote" | "in_production" | "delivered" | "closed_won" | "closed_lost" }>;

  beforeAll(async () => {
    client = await openMigrated();
    orgId = randomUUID();
    await client.db.insert(schema.organizations).values({ id: orgId, name: "Volumen", timezone: "Europe/Madrid" });
    stages = [
      { id: randomUUID(), organizationId: orgId, name: "Lead", position: 1, kind: "lead" },
      { id: randomUUID(), organizationId: orgId, name: "Presupuesto", position: 2, kind: "quote" },
      { id: randomUUID(), organizationId: orgId, name: "En produccion", position: 3, kind: "in_production" },
      { id: randomUUID(), organizationId: orgId, name: "Entregado", position: 4, kind: "delivered" },
      { id: randomUUID(), organizationId: orgId, name: "Ganado", position: 5, kind: "closed_won" },
      { id: randomUUID(), organizationId: orgId, name: "Perdido", position: 6, kind: "closed_lost" },
    ];
    await client.db.insert(schema.pipelineStages).values(stages);
    const rows = buildVolumeContacts(orgId, stages, N).map((c) => ({
      id: c.id,
      organizationId: c.organizationId,
      displayName: c.displayName,
      phoneE164: c.phoneE164,
      tags: c.tags,
      stageId: c.stageId,
      segment: c.segment,
    }));
    for (let i = 0; i < rows.length; i += 1000) {
      await client.db.insert(schema.contacts).values(rows.slice(i, i + 1000));
    }
  }, 300_000);

  afterAll(async () => {
    await client.close();
  });

  it("p95 < 200 ms", async () => {
    const repos = createRepositories(client.db);
    const deps = { ...repos, clock: { now: () => new Date() }, ids: { next: () => randomUUID() } };
    const samples: number[] = [];
    const hitsPerQuery = new Map<string, number>();
    // Calentamiento: la primera consulta compila planes y carga páginas.
    await searchContacts({ organizationId: orgId, query: "ana" }, deps);
    for (let round = 0; round < ROUNDS; round++) {
      for (const q of VOLUME_QUERIES) {
        const t0 = performance.now();
        const out = await searchContacts({ organizationId: orgId, query: q }, deps);
        samples.push(performance.now() - t0);
        hitsPerQuery.set(q, out.hits.length);
      }
    }
    const p95 = percentile(samples, 95);
    const p50 = percentile(samples, 50);
    console.info(`[E11 volumen db] N=${N} muestras=${samples.length} p50=${p50.toFixed(2)} ms p95=${p95.toFixed(2)} ms`);
    expect(hitsPerQuery.get("ana")).toBeGreaterThan(0);
    expect(hitsPerQuery.get("zzqx")).toBe(0);
    expect(hitsPerQuery.get("611")).toBeGreaterThan(0);
    expect(p95).toBeLessThan(200);
  }, 300_000);
});
