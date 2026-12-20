import type {
  ApplicationPorts,
  CatalogItem,
  Contact,
  Message,
  DataSourcePort,
  IdGenerator,
  JobPort,
  LLMPort,
  SecretsPort,
} from "@agency/core";
import type { TxRepos, UnitOfWork } from "@agency/core";
import {
  MemoryAiDraftRepository,
  MemoryAiRunRepository,
  MemoryAuditRepository,
  MemoryCrmContactRepository,
  MemoryNoteRepository,
  MemorySegmentRepository,
  MemoryStageChangeRepository,
  MemoryCatalogRepository,
  MemoryContactRepository,
  MemoryConversationRepository,
  MemoryInboundEventRepository,
  MemoryMessageRepository,
  MemoryOutboxRepository,
  MemoryPipelineStageRepository,
  MemoryProjectRepository,
  MemoryQuoteRepository,
  MemorySecretRepository,
} from "./repos";
import { SimulatedChannel, type ChannelOutcome } from "./channel";
import { InProcessRealtime } from "./realtime";
import { InProcessJobPort } from "./jobs";
import { MemoryAiRunDedupe } from "./ai";
import { SimulatedAiBudget, SimulatedDocumentSearch, SimulatedLLM } from "./llm";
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
  DEFAULT_MOCK_SCENARIO,
  LLM_SLOW_SCENARIO_MS,
  MOCK_BASE_TIME,
  type MockScenario,
} from "./scenarios";
import type { ChannelCapabilities } from "@agency/contracts";

const HOUR_MS = 60 * 60 * 1000;

export interface MockContainerOptions {
  /**
   * Escenario nombrado. Por defecto "ninguno" (camino feliz). El contenedor no lee
   * variables de entorno: el punto de entrada de la aplicación lo resuelve.
   */
  scenario?: MockScenario;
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
  readonly scenario: MockScenario;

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
  quotes: MemoryQuoteRepository;
  crmContacts: MemoryCrmContactRepository;
  crmStages: MemoryStageChangeRepository;
  notes: MemoryNoteRepository;
  audit: MemoryAuditRepository;
  segments: MemorySegmentRepository;

  channel: SimulatedChannel;
  realtime: InProcessRealtime;
  jobs: JobPort;
  llm: LLMPort;
  /** Consumo diario de IA en memoria (lo lee /admin/health). */
  aiBudget: SimulatedAiBudget = new SimulatedAiBudget();
  /** Búsqueda documental simulada para el pipeline de IA. */
  documents: SimulatedDocumentSearch = new SimulatedDocumentSearch();
  /** Deduplicación de ejecuciones de IA por id de evento (ai.run.requested). */
  aiRunDedupe: MemoryAiRunDedupe = new MemoryAiRunDedupe();
  /**
   * Unidad de trabajo en memoria: no hay transacciones (no-op). Pasa los mismos repositorios
   * y, si el caso de uso lanza, lo escrito antes no se deshace. La atomicidad real se prueba en db.
   */
  readonly uow: UnitOfWork<TxRepos> = {
    run: (fn) =>
      fn({
        conversations: this.conversations,
        messages: this.messages,
        receipts: this.messages,
        outbox: this.outbox,
        inboundEvents: this.inboundEvents,
        contacts: this.contacts,
        catalog: this.catalog,
        quotes: this.quotes,
        aiDrafts: this.aiDrafts,
      }),
  };

  dataSource: DataSourcePort;
  secretsPort: SecretsPort;
  clock: ControllableClock;
  ids: IdGenerator;

  constructor(options: MockContainerOptions = {}) {
    this.scenario = options.scenario ?? DEFAULT_MOCK_SCENARIO;
    const s = this.scenario;

    // Reloj: parte del instante base de los fixtures. ventana-cerrada avanza 25 h
    // para que los inbound de fixtures queden fuera de la ventana de 24 h.
    this.clock = new ControllableClock(MOCK_BASE_TIME);
    if (s === "ventana-cerrada") this.clock.advance(25 * HOUR_MS);
    this.ids = { next: () => crypto.randomUUID() };

    // Repositorios (puertos de datos)
    this.conversations = new MemoryConversationRepository();
    this.messages = new MemoryMessageRepository();
    this.inboundEvents = new MemoryInboundEventRepository();
    this.contacts = new MemoryContactRepository();
    this.aiRuns = new MemoryAiRunRepository();
    this.aiDrafts = new MemoryAiDraftRepository();
    this.catalog = new MemoryCatalogRepository();
    this.projects = new MemoryProjectRepository();
    this.pipelineStages = new MemoryPipelineStageRepository();
    this.secrets = new MemorySecretRepository();
    this.quotes = new MemoryQuoteRepository();
    this.outbox = new MemoryOutboxRepository(this.clock);
    this.audit = new MemoryAuditRepository();
    this.crmContacts = new MemoryCrmContactRepository(this.contacts, this.pipelineStages);
    this.crmStages = new MemoryStageChangeRepository(this.contacts, this.projects, this.audit);
    this.notes = new MemoryNoteRepository();
    this.segments = new MemorySegmentRepository();

    // Canal: el escenario fija la cola determinista o la tasa de unknown.
    // envio-fallido: dos envíos permanentes; el operador reintenta dos veces y el tercero sale.
    // Los transitorios no van aquí: con backoff, el reintento no ocurre en la misma petición
    // (ver docs/decisions/e6-jobs-realtime.md y las pruebas de reintento en packages/mock).
    const outcomes: ChannelOutcome[] = s === "envio-fallido" ? ["permanent", "permanent"] : [];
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
   * la ventana de atención del canal se calcula sobre datos sembrados. Reemplaza cada fila entera, con su control
   * (D99): save() no escribe el control de una fila existente (D97).
   */
  async seedConversations(conversations: ConversationFixture[]): Promise<void> {
    for (const conversation of conversations) {
      await this.conversations.sembrar(conversation);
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
    await this.seedMessages();
    await this.seedDrafts();

    if (this.scenario === "conflicto-automode") {
      const target = CONVERSATIONS[0];
      if (!target) return;
      const current = await this.conversations.findById(target.id, target.organizationId);
      if (!current) return;
      // La IA se activa (versión 2, con la que arranca la ejecución) y, después, el operador escribe (versión 3). Ambos
      // cambios pasan por el CAS del modo, igual que en producción; save() ya no mueve la versión (D97).
      const activada = await this.conversations.setAutomodeIfVersion(target.id, target.organizationId, current.version, "AI_ON", null);
      if (!activada) return;
      await this.conversations.setAutomodeIfVersion(
        target.id,
        target.organizationId,
        activada.version,
        "AI_ON",
        "Conflicto: el operador escribió mientras la IA preparaba respuesta",
      );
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
   * Un inbound del contacto (seq 1) y una respuesta (seq 2) por conversación. La construcción de
   * las filas está en `fixtureMessagesFor`, compartida con el contenedor live (packages/db).
   */
  private async seedMessages(): Promise<void> {
    for (const [index, conv] of CONVERSATIONS.entries()) {
      for (const message of fixtureMessagesFor(conv, index)) {
        await this.messages.save(message);
      }
    }
  }

  /**
   * Borradores pendientes de la IA (`SEED_DRAFTS`): cada prueba E2E usa uno distinto para no pisarse.
   */
  private async seedDrafts(): Promise<void> {
    for (const draft of SEED_DRAFTS) {
      const target = CONVERSATIONS[draft.conversationIndex];
      if (!target) continue;
      await this.aiDrafts.create({
        organizationId: target.organizationId,
        conversationId: target.id,
        messageId: null,
        aiRunId: null,
        reason: draft.reason,
        body: draft.body,
        actions: null,
        status: "pending",
        decidedByMembershipId: null,
        decidedAt: null,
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

/** Id determinista de un mensaje sembrado: índice de conversación y seq. */
export function fixtureMessageId(conversationIndex: number, seq: number): string {
  const n = conversationIndex * 10 + seq;
  return `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/** Borradores pendientes de la IA sembrados: uno en José Sánchez y otro en Raquel Fernández. */
export const SEED_DRAFTS: ReadonlyArray<{ conversationIndex: number; body: string; reason: string }> = [
  {
    conversationIndex: 4,
    body: "Su proyecto estará listo en tres semanas. ¿Le envío el calendario de entrega?",
    reason: "Consulta de plazo de entrega",
  },
  {
    conversationIndex: 5,
    body: "Le confirmo la fecha de entrega del pedido para la próxima semana.",
    reason: "Confirmación de fecha",
  },
];

/**
 * Mensajes sembrados de una conversación: un inbound del contacto (seq 1) y una respuesta (seq 2).
 * La autoría de la respuesta sigue al modo: IA si AI_ON, operador si HUMAN.
 */
export function fixtureMessagesFor(conv: ConversationFixture, index: number): Message[] {
  const at = conv.lastInboundAt ?? conv.createdAt;
  const inbound: Message = {
    id: fixtureMessageId(index, 1),
    organizationId: conv.organizationId,
    conversationId: conv.id,
    seq: 1,
    direction: "inbound",
    authorType: "contact",
    authorMembershipId: null,
    aiRunId: null,
    contentType: "text",
    body: `Hola, quisiera información sobre ${conv.contactName.split(" ")[0]}`,
    content: { type: "text", text: `Hola, quisiera información sobre ${conv.contactName.split(" ")[0]}` },
    status: "received",
    providerMessageId: `wamid.seed.${index}.1`,
    clientRef: `seed-${index}-1`,
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    createdAt: at,
  };
  const reply = "Le atendemos en breve.";
  const outbound: Message = {
    ...inbound,
    id: fixtureMessageId(index, 2),
    seq: 2,
    direction: "outbound",
    authorType: conv.automode === "AI_ON" ? "ai" : "human",
    contentType: "text",
    body: reply,
    content: { type: "text", text: reply },
    status: "sent",
    providerMessageId: `wamid.seed.${index}.2`,
    clientRef: `seed-${index}-2`,
    sentAt: at,
    deliveredAt: at,
    createdAt: at,
  };
  return [inbound, outbound];
}
