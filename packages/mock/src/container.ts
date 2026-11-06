import type {
  ApplicationPorts,
  CatalogItem,
  Contact,
  Conversation,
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
import { SimulatedChannel, type ChannelOutcome } from "./channel";
import { InProcessRealtime } from "./realtime";
import { InProcessJobPort } from "./jobs";
import { SimulatedLLM } from "./llm";
import { SimulatedDataSource } from "./sources";
import { DevSecretsPort } from "./secrets";
import { ControllableClock } from "./clock";
import {
  CATALOG,
  CHANNELS,
  CONTACTS,
  CONVERSATIONS,
  type ConversationFixture,
  ORGS,
  PIPELINE_STAGES,
  PROJECTS,
} from "./fixtures";
import {
  LLM_SLOW_SCENARIO_MS,
  MOCK_BASE_TIME,
  MOCK_SCENARIO_ENV,
  type MockScenario,
  parseMockScenario,
} from "./scenarios";
import type { ChannelCapabilities } from "@agency/contracts";

const HOUR_MS = 60 * 60 * 1000;

export interface MockContainerOptions {
  /**
   * Escenario nombrado. Si se omite se lee `MOCK_SCENARIO` de `env`.
   * Un valor desconocido lanza error.
   */
  scenario?: MockScenario;
  /** Fuente de variables de entorno. Por defecto process.env. */
  env?: Record<string, string | undefined>;
  channelCapabilities?: ChannelCapabilities;
  channelFailRate?: number;
  channelPermanentFailRate?: number;
  channelUnknownRate?: number;
  llmScenario?: string;
  llmSlowMs?: number;
  llmError?: boolean;
}

export interface AutomodeConflict {
  conversationId: string;
  aiRunId: string;
  expectedVersion: number;
  currentVersion: number;
}

export class MockContainer implements ApplicationPorts {
  readonly scenario: MockScenario | undefined;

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

  channel: SimulatedChannel;
  realtime: RealtimePort;
  jobs: JobPort;
  llm: LLMPort;
  dataSource: DataSourcePort;
  secretsPort: SecretsPort;
  clock: ControllableClock;
  idGenerator: IdGenerator;

  constructor(options: MockContainerOptions = {}) {
    this.scenario = options.scenario ?? parseMockScenario((options.env ?? process.env)[MOCK_SCENARIO_ENV]);
    const s = this.scenario;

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

    // Reloj: parte del instante base de los fixtures. ventana-cerrada avanza 25 h
    // para que los inbound de fixtures queden fuera de la ventana de 24 h.
    this.clock = new ControllableClock(MOCK_BASE_TIME);
    if (s === "ventana-cerrada") this.clock.advance(25 * HOUR_MS);
    this.idGenerator = { next: () => crypto.randomUUID() };

    // Canal: el escenario fija la cola determinista o la tasa de unknown.
    const outcomes: ChannelOutcome[] = s === "envio-fallido" ? ["transient", "permanent"] : [];
    this.channel = new SimulatedChannel({
      capabilities: options.channelCapabilities ?? CHANNELS[0]!.capabilities as ChannelCapabilities,
      sendDelayMs: 300,
      failRate: options.channelFailRate ?? 0,
      permanentFailRate: options.channelPermanentFailRate ?? 0,
      unknownRate: s === "envio-desconocido" ? 1 : (options.channelUnknownRate ?? 0),
      outcomes,
      clock: this.clock,
    });

    this.realtime = new InProcessRealtime();
    this.jobs = new InProcessJobPort();

    // LLM: el escenario fija la respuesta guionada, el retardo o el error.
    this.llm = new SimulatedLLM({
      scenario: s === "cliente-enojado" ? "cliente-enojado" : (options.llmScenario ?? "default"),
      slowMs: s === "llm-lento" ? LLM_SLOW_SCENARIO_MS : (options.llmSlowMs ?? 0),
      error: s === "llm-error" || (options.llmError ?? false),
    });

    this.dataSource = new SimulatedDataSource({ clock: this.clock, stale: s === "datos-desactualizados" });
    this.secretsPort = new DevSecretsPort();
  }

  seedCatalog(items: Array<Omit<CatalogItem, "updatedAt">>): void {
    for (const item of items) {
      this.catalog.upsert(item as CatalogItem);
    }
  }

  seedContacts(contacts: Array<Omit<Contact, "createdAt" | "updatedAt">>): void {
    for (const c of contacts) {
      this.contacts.upsert(c as Contact);
    }
  }

  /**
   * Siembra conversaciones y registra su último inbound en el canal, de modo que
   * la ventana de atención del canal se calcula sobre datos sembrados.
   */
  async seedConversations(conversations: ConversationFixture[]): Promise<void> {
    for (const conversation of conversations) {
      await this.conversations.save(conversation);
      if (conversation.lastInboundAt) {
        this.channel.recordInbound(conversation.id, conversation.lastInboundAt);
      }
    }
  }

  /**
   * Siembra el conjunto completo de fixtures según el escenario activo:
   * catálogo, contactos, pipeline, proyectos, conversaciones (salvo inbox-vacia)
   * y, en conflicto-automode, una ejecución de IA con versión obsoleta.
   */
  async seedFixtures(): Promise<void> {
    this.seedCatalog(CATALOG);
    this.seedContacts(CONTACTS);
    for (const stage of PIPELINE_STAGES) {
      await this.pipelineStages.upsert(stage);
    }
    for (const project of PROJECTS) {
      await this.projects.save(project);
    }

    if (this.scenario === "inbox-vacia") return;
    await this.seedConversations(CONVERSATIONS);

    if (this.scenario === "conflicto-automode") {
      const target = CONVERSATIONS[0];
      if (!target) return;
      const current = await this.conversations.findById(target.id, target.organizationId);
      if (!current) return;
      // El operador escribió después de que la IA empezara: la versión avanzó de 2 a 3.
      const bumped: Conversation = {
        ...current,
        version: 3,
        automode: "AI_ON",
        automodeReason: "Conflicto: el operador escribió mientras la IA preparaba respuesta",
      };
      await this.conversations.save(bumped);
      await this.aiRuns.create({
        organizationId: target.organizationId,
        conversationId: target.id,
        triggeringMessageId: null,
        stage: "generator",
        promptVersionId: null,
        modelProfileId: null,
        inputHash: null,
        input: { expectedVersion: 2 },
        output: null,
        status: "running",
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        latencyMs: null,
        error: null,
        finishedAt: null,
      });
    }
  }

  /**
   * Ejecuciones de IA en curso cuya versión esperada ya no coincide con la de la
   * conversación. Es la regla de CAS que el caso de uso aplicará en core.
   */
  async findAutomodeConflicts(): Promise<AutomodeConflict[]> {
    const conflicts: AutomodeConflict[] = [];
    for (const org of ORGS) {
      for (const run of await this.aiRuns.listRunning(org.id)) {
        const expected = (run.input as { expectedVersion?: unknown } | null)?.expectedVersion;
        if (typeof expected !== "number") continue;
        const conv = await this.conversations.findById(run.conversationId, org.id);
        if (conv && conv.version !== expected) {
          conflicts.push({
            conversationId: conv.id,
            aiRunId: run.id,
            expectedVersion: expected,
            currentVersion: conv.version,
          });
        }
      }
    }
    return conflicts;
  }
}
