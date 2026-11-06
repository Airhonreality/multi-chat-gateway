import { DevSecretsPort } from "@agency/mock";
import { createLiveContainer } from "../src/live-container";
import { atomicityContract } from "./atomicity-contract";
import { createPgTestDatabase, describePg } from "./pg-helpers";

/* Atomicidad de los casos de uso multi-paso sobre Postgres real (requiere DATABASE_URL). */

atomicityContract(
  "Postgres real",
  async () => {
    const pgTest = await createPgTestDatabase();
    const container = await createLiveContainer({ databaseUrl: pgTest.url, secrets: new DevSecretsPort() });
    return { container, dispose: pgTest.dispose };
  },
  describePg,
);
