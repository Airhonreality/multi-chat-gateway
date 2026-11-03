import type {
  ApplicationPorts,
  ChannelPort,
  Clock,
  DataSourcePort,
  IdGenerator,
  JobPort,
  LLMPort,
  RealtimePort,
  SecretsPort,
} from "@agency/core";
import {
  MemoryAiDraftRepository,
  MemoryAiRunRepository,
  MemoryCatalogRepository,
  MemoryContactRepository,
  MemoryConversationRepository,
  MemoryInboundEventRepository,
  MemoryMessageRepository,
  MemoryOutboxRepository,
  MemoryPipelineStageRepository,
  MemoryProjectRepository,
  MemorySecretRepository,
} from "./repos";
import { SimulatedChannel } from "./channel";
import { InProcessRealtime } from "./realtime";
import { InProcessJobPort } from "./jobs";
import { SimulatedLLM } from "./llm";
import { SimulatedDataSource } from "./sources";
import { DevSecretsPort } from "./secrets";
import { ControllableClock } from "./clock";
import type { ChannelCapabilities } from "@agency/contracts";

export interface MockContainerOptions {
  channelCapabilities?: ChannelCapabilities;
  channelFailRate?: number;
  channelPermanentFailRate?: number;
  channelUnknownRate?: number;
  llmScenario?: string;
  llmSlowMs?: number;
  llmError?: boolean;
}

export class MockContainer implements ApplicationPorts {
  conversations: MemoryConversationRepository;
  messages: MemoryMessageRepository;
  outbox: MemoryOutboxRepository;
  inboundEvents: MemoryInboundEventRepository;
  contacts: MemoryContactRepository;
  aiRuns: MemoryAiRunRepository;
  aiDrafts: MemoryAiDraftRepository;
  catalog: MemoryCatalogRepository;
  projects: MemoryProjectRepository;
  pipelineStages: MemoryPipelineStageRepository;
  secrets: MemorySecretRepository;

  channel: ChannelPort;
  realtime: RealtimePort;
  jobs: JobPort;
  llm: LLMPort;
  dataSource: DataSourcePort;
  secretsPort: SecretsPort;
  clock: Clock;
  idGenerator: IdGenerator;

  constructor(options: MockContainerOptions = {}) {
    // Repositorios (puertos de datos)
    this.conversations = new MemoryConversationRepository();
    this.messages = new MemoryMessageRepository();
    this.outbox = new MemoryOutboxRepository();
    this.inboundEvents = new MemoryInboundEventRepository();
    this.contacts = new MemoryContactRepository();
    this.aiRuns = new MemoryAiRunRepository();
    this.aiDrafts = new MemoryAiDraftRepository();
    this.catalog = new MemoryCatalogRepository();
    this.projects = new MemoryProjectRepository();
    this.pipelineStages = new MemoryPipelineStageRepository();
    this.secrets = new MemorySecretRepository();

    // Puertos de infraestructura
    this.clock = new ControllableClock();
    this.idGenerator = { next: () => crypto.randomUUID() };

    this.channel = new SimulatedChannel({
      capabilities: options.channelCapabilities ?? {
        maxTextLength: 4096,
        supportsTemplates: true,
        customerWindowHours: 24,
        supportsMedia: ["image", "document"],
        supportsTyping: true,
        supportsReadReceipts: true,
        deliveryGuarantee: "webhook-status",
        idempotentSend: false,
      },
      sendDelayMs: 300,
      failRate: options.channelFailRate ?? 0,
      permanentFailRate: options.channelPermanentFailRate ?? 0,
      unknownRate: options.channelUnknownRate ?? 0,
      clock: this.clock as ControllableClock,
    });

    this.realtime = new InProcessRealtime();
    this.jobs = new InProcessJobPort();
    this.llm = new SimulatedLLM({
      scenario: options.llmScenario ?? "default",
      slowMs: options.llmSlowMs ?? 0,
      error: options.llmError ?? false,
    });
    this.dataSource = new SimulatedDataSource();
    this.secretsPort = new DevSecretsPort();
  }

  seedCatalog(items: Array<Omit<import("@agency/core").CatalogItem, "updatedAt">>): void {
    for (const item of items) {
      this.catalog.upsert(item as import("@agency/core").CatalogItem & { updatedAt: Date });
    }
  }

  seedContacts(contacts: Array<Omit<import("@agency/core").Contact, "createdAt" | "updatedAt">>): void {
    for (const c of contacts) {
      this.contacts.upsert(c as import("@agency/core").Contact);
    }
  }
}
