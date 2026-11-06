import { describe } from "vitest";
import { repositoryContract, type RepositoryHarness } from "@agency/core/test/repository-contract";
import { type DbClient } from "../src/connection";
import { createRepositories } from "../src/repositories";
import * as schema from "../src/schema";
import { openMigrated } from "./helpers";

// Repositorios Drizzle sobre PGlite en memoria, con RLS activo (rol app_user en cada acceso por organización).
async function makeDrizzleHarness(): Promise<RepositoryHarness> {
  const client: DbClient = await openMigrated();
  const repos = createRepositories(client.db);
  return {
    repos,
    prepare: async (w) => {
      await client.db.insert(schema.organizations).values([
        { id: w.orgA, name: "Org A", timezone: "Europe/Madrid" },
        { id: w.orgB, name: "Org B", timezone: "Europe/Madrid" },
      ]);
      await client.db.insert(schema.channels).values([
        { id: w.channelA, organizationId: w.orgA, provider: "simulated", displayName: "Canal A", externalAccountId: w.channelA, status: "active", capabilities: {} },
        { id: w.channelB, organizationId: w.orgB, provider: "simulated", displayName: "Canal B", externalAccountId: w.channelB, status: "active", capabilities: {} },
      ]);
    },
    seedStages: async (stages) => {
      for (const s of stages) await repos.pipelineStages.save(s);
    },
    close: () => client.close(),
  };
}

describe("E5: suite de contrato contra repositorios Drizzle (PGlite + RLS)", () => {
  repositoryContract("drizzle (PGlite)", makeDrizzleHarness);
});
