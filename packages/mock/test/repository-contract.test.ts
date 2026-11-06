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
  MemoryPipelineStageRepository,
  MemorySecretRepository,
  MemoryAuditRepository,
  MemoryCrmContactRepository,
  MemoryNoteRepository,
  MemorySegmentRepository,
  MemoryStageChangeRepository,
  MemoryProjectRepository as MemoryProjects,
} from "../src/repos";

// Implementación en memoria de la suite de contrato de repositorios (E5).
async function makeMockHarness(): Promise<RepositoryHarness> {
  const stages = new MemoryPipelineStageRepository();
  // Los repositorios CRM comparten almacén con contactos, proyectos y auditoría, como en la base.
  const contacts = new MemoryContactRepository();
  const projects = new MemoryProjects();
  const audit = new MemoryAuditRepository();
  const messages = new MemoryMessageRepository();
  return {
    receipts: messages,
    repos: {
      conversations: new MemoryConversationRepository(),
      messages,
      outbox: new MemoryOutboxRepository(),
      inboundEvents: new MemoryInboundEventRepository(),
      contacts,
      aiRuns: new MemoryAiRunRepository(),
      aiDrafts: new MemoryAiDraftRepository(),
      catalog: new MemoryCatalogRepository(),
      projects,
      pipelineStages: stages,
      secrets: new MemorySecretRepository(),
      crmContacts: new MemoryCrmContactRepository(contacts, stages),
      crmStages: new MemoryStageChangeRepository(contacts, projects, audit),
      notes: new MemoryNoteRepository(),
      audit,
      segments: new MemorySegmentRepository(),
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
