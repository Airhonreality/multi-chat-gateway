import { DevSecretsPort } from "@agency/mock";
import { createLiveContainer } from "../src/live-container";
import { atomicityContract } from "./atomicity-contract";

/* Atomicidad de los casos de uso multi-paso sobre PGlite (ver atomicity-contract.ts). */

atomicityContract("PGlite", async () => ({
  container: await createLiveContainer({ secrets: new DevSecretsPort() }),
  dispose: async () => undefined,
}));
