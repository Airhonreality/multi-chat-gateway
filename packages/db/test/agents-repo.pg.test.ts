import { randomUUID } from "node:crypto";
import * as schema from "../src/schema";
import { agentsRepoContract, type AgentsHarness } from "./agents-repo-contract";
import { createPgTestDatabase, describePg } from "./pg-helpers";

// Los mismos casos de contrato sobre Postgres real con RLS. Sin DATABASE_URL se omiten.
describePg("repositorios de agentes sobre Postgres real", () => {
  agentsRepoContract(async () => {
    const pgt = await createPgTestDatabase();
    const harness: AgentsHarness = {
      db: pgt.client.db,
      seedOrgs: async () => {
        const orgA = randomUUID();
        const orgB = randomUUID();
        await pgt.client.db.insert(schema.organizations).values([
          { id: orgA, name: "Org A", timezone: "Europe/Madrid" },
          { id: orgB, name: "Org B", timezone: "Europe/Madrid" },
        ]);
        return { orgA, orgB };
      },
    };
    return { harness, close: () => pgt.dispose() };
  });
});
