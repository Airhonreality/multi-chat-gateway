import * as schema from "../src/schema";
import { openMigrated } from "./helpers";
import { agentsRepoContract, type AgentsHarness } from "./agents-repo-contract";
import { randomUUID } from "node:crypto";

// Repositorios de agentes, flujos y fuentes sobre PGlite migrado con RLS (siempre se ejecuta).
agentsRepoContract(async () => {
  const client = await openMigrated();
  const harness: AgentsHarness = {
    db: client.db,
    seedOrgs: async () => {
      const orgA = randomUUID();
      const orgB = randomUUID();
      await client.db.insert(schema.organizations).values([
        { id: orgA, name: "Org A", timezone: "Europe/Madrid" },
        { id: orgB, name: "Org B", timezone: "Europe/Madrid" },
      ]);
      return { orgA, orgB };
    },
  };
  return { harness, close: () => client.close() };
});
