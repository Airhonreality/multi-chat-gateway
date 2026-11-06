import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { count, sql } from "drizzle-orm";
import { type DbClient } from "../src/connection";
import * as schema from "../src/schema";
import { seedFixtures } from "../scripts/seed";
import { CATALOG, CONTACTS, CHANNELS, ORGS, PIPELINE_STAGES, PROJECTS } from "../../mock/src/fixtures";
import { openMigrated } from "./helpers";

describe("E5: seed equivalente a los fixtures del mock", () => {
  let client: DbClient;

  beforeEach(async () => {
    client = await openMigrated();
  });

  afterEach(async () => {
    await client.close();
  });

  async function counts() {
    const tables = {
      organizations: schema.organizations,
      channels: schema.channels,
      pipelineStages: schema.pipelineStages,
      projects: schema.projects,
      contacts: schema.contacts,
      catalogItems: schema.catalogItems,
    };
    const out: Record<string, number> = {};
    for (const [k, t] of Object.entries(tables)) {
      const [r] = await client.db.select({ n: count() }).from(t);
      out[k] = Number(r?.n ?? 0);
    }
    return out;
  }

  it("carga los fixtures: 2 organizaciones, 25 contactos y 100 productos", async () => {
    await seedFixtures(client.db);
    const c = await counts();
    expect(c.organizations).toBe(ORGS.length);
    expect(c.organizations).toBe(2);
    expect(c.contacts).toBe(CONTACTS.length);
    expect(c.contacts).toBe(25);
    expect(c.catalogItems).toBe(CATALOG.length);
    expect(c.catalogItems).toBe(100);
    expect(c.channels).toBe(CHANNELS.length);
    expect(c.pipelineStages).toBe(PIPELINE_STAGES.length);
    expect(c.projects).toBe(PROJECTS.length);
  });

  it("es idempotente: una segunda ejecución no duplica ni altera filas", async () => {
    await seedFixtures(client.db);
    const before = await counts();
    await seedFixtures(client.db);
    expect(await counts()).toEqual(before);
  });

  it("las referencias de etapa de los contactos apuntan a etapas existentes", async () => {
    await seedFixtures(client.db);
    const res = await client.db.execute<{ n: number }>(sql`
      select count(*)::int as n from contacts c
       where c.stage_id is not null
         and not exists (select 1 from pipeline_stages p where p.id = c.stage_id)`);
    expect(res.rows[0]?.n).toBe(0);
  });
});
