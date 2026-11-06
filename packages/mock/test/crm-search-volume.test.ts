import { describe, expect, it } from "vitest";
import { normalizeSearchText, searchContacts } from "@agency/core";
import { buildVolumeContacts, percentile, VOLUME_QUERIES } from "@agency/core/test/crm-volume-data";
import { MockContainer } from "../src/container";

/**
 * Latencia de la búsqueda global con 10.000 contactos en el contenedor mock (E11).
 * Método: 10.000 contactos sembrados en memoria; 400 búsquedas (8 textos distintos, en rotación)
 * medidas con performance.now() sobre el caso de uso searchContacts, con límite 20.
 * Criterio: p95 < 200 ms.
 */
const ORG = "a0000000-0000-4000-8000-000000000001";
const N = 10_000;
const ROUNDS = 50;

describe("E11: búsqueda global con 10.000 contactos (mock)", () => {
  it("p95 < 200 ms", async () => {
    const c = new MockContainer();
    const stages = [
      { id: "50000000-0001-4000-8000-000000000001", organizationId: ORG, name: "Lead", position: 1, kind: "lead" as const },
      { id: "50000000-0002-4000-8000-000000000002", organizationId: ORG, name: "Presupuesto", position: 2, kind: "quote" as const },
      { id: "50000000-0003-4000-8000-000000000003", organizationId: ORG, name: "En produccion", position: 3, kind: "in_production" as const },
      { id: "50000000-0004-4000-8000-000000000004", organizationId: ORG, name: "Entregado", position: 4, kind: "delivered" as const },
      { id: "50000000-0005-4000-8000-000000000005", organizationId: ORG, name: "Ganado", position: 5, kind: "closed_won" as const },
      { id: "50000000-0006-4000-8000-000000000006", organizationId: ORG, name: "Perdido", position: 6, kind: "closed_lost" as const },
    ];
    for (const s of stages) await c.pipelineStages.upsert(s);
    for (const contact of buildVolumeContacts(ORG, stages, N)) await c.contacts.upsert(contact);

    const samples: number[] = [];
    const hitsPerQuery = new Map<string, number>();
    for (let round = 0; round < ROUNDS; round++) {
      for (const q of VOLUME_QUERIES) {
        const t0 = performance.now();
        const out = await searchContacts({ organizationId: ORG, query: q }, c);
        samples.push(performance.now() - t0);
        hitsPerQuery.set(q, out.hits.length);
      }
    }
    const p95 = percentile(samples, 95);
    const p50 = percentile(samples, 50);
    console.info(`[E11 volumen mock] N=${N} muestras=${samples.length} p50=${p50.toFixed(2)} ms p95=${p95.toFixed(2)} ms`);
    expect(hitsPerQuery.get("ana")).toBeGreaterThan(0);
    expect(hitsPerQuery.get("zzqx")).toBe(0);
    expect(normalizeSearchText("  URGENTE ")).toBe("urgente");
    expect(p95).toBeLessThan(200);
  }, 120_000);
});
