import { repositoryContract, type RepositoryHarness } from "@agency/core/test/repository-contract";
import { DevSecretsPort } from "@agency/mock";
import { createLiveContainer } from "../src/live-container";
import * as schema from "../src/schema";
import { createPgTestDatabase, describePg } from "./pg-helpers";

/* E6 §12: la misma suite de contrato de repositorios que PGlite, sobre Postgres real con RLS. */

async function makePgHarness(): Promise<RepositoryHarness> {
  const pgt = await createPgTestDatabase();
  const live = await createLiveContainer({ pglite: pgt.client, secrets: new DevSecretsPort() });
  return {
    repos: live,
    receipts: live.receipts,
    prepare: async (w) => {
      await pgt.client.db.insert(schema.organizations).values([
        { id: w.orgA, name: "Org A", timezone: "Europe/Madrid" },
        { id: w.orgB, name: "Org B", timezone: "Europe/Madrid" },
      ]);
      await pgt.client.db.insert(schema.channels).values([
        { id: w.channelA, organizationId: w.orgA, provider: "simulated", displayName: "Canal A", externalAccountId: w.channelA, status: "active", capabilities: {} },
        { id: w.channelB, organizationId: w.orgB, provider: "simulated", displayName: "Canal B", externalAccountId: w.channelB, status: "active", capabilities: {} },
      ]);
    },
    seedStages: async (stages) => {
      for (const s of stages) await live.pipelineStages.save(s);
    },
    close: () => pgt.dispose(),
  };
}

repositoryContract("live (Postgres real + RLS)", makePgHarness, describePg);
