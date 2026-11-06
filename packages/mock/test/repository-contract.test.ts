import { describe } from "vitest";
import { repositoryContract, type RepositoryHarness } from "@agency/core/test/repository-contract";
import {
  MemoryConversationRepository,
  MemoryMessageRepository,
  MemoryOutboxRepository,
  MemoryInboundEventRepository,
  MemoryContactRepository,
  MemoryAiRunRepository,
  MemoryAiDraftRepository,
  MemoryCatalogRepository,
  MemoryProjectRepository,
  MemoryPipelineStageRepository,
  MemorySecretRepository,
} from "../src/repos";

// Implementación en memoria de la suite de contrato de repositorios (E5).
async function makeMockHarness(): Promise<RepositoryHarness> {
  const stages = new MemoryPipelineStageRepository();
  return {
    repos: {
      conversations: new MemoryConversationRepository(),
      messages: new MemoryMessageRepository(),
      outbox: new MemoryOutboxRepository(),
      inboundEvents: new MemoryInboundEventRepository(),
      contacts: new MemoryContactRepository(),
      aiRuns: new MemoryAiRunRepository(),
      aiDrafts: new MemoryAiDraftRepository(),
      catalog: new MemoryCatalogRepository(),
      projects: new MemoryProjectRepository(),
      pipelineStages: stages,
      secrets: new MemorySecretRepository(),
    },
    prepare: async () => {},
    seedStages: async (list) => {
      for (const s of list) await stages.upsert(s);
    },
    close: async () => {},
  };
}

describe("E5: suite de contrato contra repositorios mock", () => {
  repositoryContract("mock (memoria)", makeMockHarness);
});
