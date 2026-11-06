import { describe } from "vitest";
import { crmUseCaseContract, type CrmUseCaseHarness } from "@agency/core/test/crm-usecases-contract";
import { MockContainer } from "../src/container";

// Casos de uso del CRM sobre el contenedor mock (repositorios en memoria).
async function makeMockHarness(): Promise<CrmUseCaseHarness> {
  const container = new MockContainer();
  return {
    repos: container,
    clock: container.clock,
    ids: container.ids,
    prepare: async () => {},
    seedStages: async (list) => {
      for (const stage of list) await container.pipelineStages.upsert(stage);
    },
    close: async () => {},
  };
}

describe("E11: casos de uso del CRM contra repositorios mock", () => {
  crmUseCaseContract("mock (memoria)", makeMockHarness);
});
