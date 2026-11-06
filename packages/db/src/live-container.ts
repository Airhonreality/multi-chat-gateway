// Contenedor live (E5): la misma forma que MockContainer (packages/mock/src/container.ts), con
// repositorios Drizzle sobre PGlite y RLS activo. Los adaptadores no-DB (canal, LLM, datos,
// realtime, jobs, secretos y reloj) son los simulados de @agency/mock; el reloj de este contenedor
// es el real salvo que se pase otro. Ver docs/decisions/e5-base-de-datos.md, sección 8.
import { randomUUID } from "node:crypto";
import type {
  AiBudgetPort,
  AiRunDedupePort,
  ApplicationPorts,
  AuditRepository,
  ChannelPort,
  Clock,
  Contact,
  CatalogItem,
  Conversation,
  CrmContactRepository,
  DataSourcePort,
  DocumentSearchPort,
  IdGenerator,
  JobPort,
  LLMPort,
  NoteRepository,
  Project,
  RealtimePort,
  SecretsPort,
  SegmentRepository,
  StageChangeRepository,
  PipelineStage,
} from "@agency/core";
import type { ChannelCapabilities } from "@agency/contracts";
import {
  CHANNELS,
  CONVERSATIONS,
  InProcessJobPort,
  InProcessRealtime,
  ORGS,
  SEED_DRAFTS,
  SimulatedChannel,
  SimulatedDataSource,
  SimulatedDocumentSearch,
  SimulatedLLM,
  fixtureMessagesFor,
  type ConversationFixture,
} from "@agency/mock";
import { type DbClient, openDatabase } from "./connection";
import { migrateDatabase } from "./migrate";
import {
  type DrizzleRepositories,
  createRepositories,
  DrizzleAiRunRepository,
  DrizzleAiDraftRepository,
  DrizzleContactRepository,
  DrizzleConversationRepository,
  DrizzleMessageRepository,
  DrizzleMessageReceiptRepository,
  DrizzleOutboxRepository,
  DrizzleInboundEventRepository,
  DrizzleCatalogRepository,
  DrizzleProjectRepository,
  DrizzlePipelineStageRepository,
  DrizzleQuoteRepository,
  DrizzleSecretRepository,
} from "./repositories";
import { seedFixtures as seedBaseFixtures } from "./seed";

/** Canal simulado que usa el contenedor: el de mock más la ventana de atención de inbound. */
export type LiveChannel = ChannelPort & {
  recordInbound(conversationId: string, at: Date): void;
};

export interface LiveContainerOptions {
  /**
   * Base PGlite: una ruta (base en disco) o una conexión ya abierta. Sin valor, base en memoria.
   * Con conexión ya abierta el contenedor no la cierra.
   */
  pglite?: string | DbClient;
  /** URL de Postgres (Neon). Aún no hay driver en este entorno: se rechaza en vez de simularla. */
  databaseUrl?: string;
  clock?: Clock;
  ids?: IdGenerator;
  /** Obligatorio: el de desarrollo (DevSecretsPort) usa una clave fija y no debe elegirse en silencio. */
  secrets: SecretsPort;
  channel?: LiveChannel;
  llm?: LLMPort;
  jobs?: JobPort;
  realtime?: RealtimePort;
  documents?: DocumentSearchPort;
  dataSource?: DataSourcePort;
}

/**
 * Contenedor con repositorios Drizzle. Cada método con organización abre su transacción con
 * `SET LOCAL app.organization_id` (withTenant), así que RLS aplica a todas las operaciones de
 * negocio. Las operaciones de sistema (relay del outbox, reconciliación, deduplicación de
 * ejecuciones) usan la conexión de servicio; ver e5-base-de-datos.md, sección 2.
 */
export class LiveContainer implements ApplicationPorts {
  readonly conversations: DrizzleConversationRepository;
  readonly messages: DrizzleMessageRepository;
  readonly receipts: DrizzleMessageReceiptRepository;
  readonly outbox: DrizzleOutboxRepository;
  readonly inboundEvents: DrizzleInboundEventRepository;
  readonly contacts: DrizzleContactRepository;
  readonly aiRuns: DrizzleAiRunRepository;
  readonly aiDrafts: DrizzleAiDraftRepository;
  readonly catalog: DrizzleCatalogRepository;
  readonly projects: DrizzleProjectRepository;
  readonly pipelineStages: DrizzlePipelineStageRepository;
  readonly secrets: DrizzleSecretRepository;
  readonly quotes: DrizzleQuoteRepository;
  readonly crmContacts: CrmContactRepository;
  readonly crmStages: StageChangeRepository;
  readonly notes: NoteRepository;
  readonly audit: AuditRepository;
  readonly segments: SegmentRepository;
  readonly aiBudget: AiBudgetPort;
  readonly aiRunDedupe: AiRunDedupePort;

  readonly channel: LiveChannel;
  readonly realtime: RealtimePort;
  readonly jobs: JobPort;
  readonly llm: LLMPort;
  readonly documents: DocumentSearchPort;
  readonly dataSource: DataSourcePort;
  readonly secretsPort: SecretsPort;
  readonly clock: Clock;
  readonly ids: IdGenerator;

  private readonly ownsDb: boolean;

  constructor(
    readonly client: DbClient,
    ownsDb: boolean,
    options: Omit<LiveContainerOptions, "pglite" | "databaseUrl"> & { secrets: SecretsPort },
  ) {
    this.ownsDb = ownsDb;
    const repos: DrizzleRepositories = createRepositories(client.db);
    this.conversations = repos.conversations;
    this.messages = repos.messages;
    this.receipts = repos.receipts;
    this.outbox = repos.outbox;
    this.inboundEvents = repos.inboundEvents;
    this.contacts = repos.contacts;
    this.aiRuns = repos.aiRuns;
    this.aiDrafts = repos.aiDrafts;
    this.catalog = repos.catalog;
    this.projects = repos.projects;
    this.pipelineStages = repos.pipelineStages;
    this.secrets = repos.secrets;
    this.quotes = repos.quotes;
    this.crmContacts = repos.crmContacts;
    this.crmStages = repos.crmStages;
    this.notes = repos.notes;
    this.audit = repos.audit;
    this.segments = repos.segments;
    this.aiBudget = repos.aiBudget;
    this.aiRunDedupe = repos.aiRunDedupe;

    this.clock = options.clock ?? { now: () => new Date() };
    this.ids = options.ids ?? { next: () => randomUUID() };
    this.channel =
      options.channel ??
      new SimulatedChannel({
        capabilities: CHANNELS[0]!.capabilities as ChannelCapabilities,
        sendDelayMs: 300,
        failRate: 0,
        permanentFailRate: 0,
        unknownRate: 0,
        outcomes: [],
        clock: this.clock,
      });
    this.realtime = options.realtime ?? new InProcessRealtime();
    this.jobs = options.jobs ?? new InProcessJobPort();
    this.llm = options.llm ?? new SimulatedLLM({ scenario: "default", slowMs: 0, error: false });
    this.documents = options.documents ?? new SimulatedDocumentSearch();
    this.dataSource = options.dataSource ?? new SimulatedDataSource({ clock: this.clock, stale: false });
    this.secretsPort = options.secrets;
  }

  /** Cierra la base solo si la abrió este contenedor. */
  async close(): Promise<void> {
    if (this.ownsDb) await this.client.close();
  }

  /**
   * Siembra los fixtures del mock en la base: organizaciones, canales, etapas, proyectos,
   * contactos y catálogo (seed de packages/db) más conversaciones, mensajes y borradores.
   * Idempotente: si la primera organización ya tiene conversaciones, no vuelve a sembrarlas.
   */
  async seedFixtures(): Promise<void> {
    await seedBaseFixtures(this.client.db);
    const [first] = ORGS;
    if (!first) return;
    if (await this.conversations.findById(CONVERSATIONS[0]!.id, first.id)) return;

    await this.seedConversations(CONVERSATIONS);
    for (const [index, conv] of CONVERSATIONS.entries()) {
      for (const message of fixtureMessagesFor(conv, index)) {
        await this.messages.save(message);
      }
    }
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

  /** Conversaciones y registro de su último inbound en el canal (ventana de atención). */
  async seedConversations(conversations: ConversationFixture[]): Promise<void> {
    for (const conversation of conversations) {
      await this.conversations.save(conversation);
      if (conversation.lastInboundAt) {
        this.channel.recordInbound(conversation.id, conversation.lastInboundAt);
      }
    }
  }

  async seedContacts(contacts: Array<Omit<Contact, "createdAt" | "updatedAt">>): Promise<void> {
    for (const c of contacts) await this.contacts.upsert(c as Contact);
  }

  async seedCatalog(items: Array<Omit<CatalogItem, "updatedAt">>): Promise<void> {
    for (const item of items) await this.catalog.upsert(item as CatalogItem);
  }

  async seedProjects(projects: Project[]): Promise<void> {
    for (const p of projects) await this.projects.save(p);
  }

  async seedStages(stages: PipelineStage[]): Promise<void> {
    for (const s of stages) await this.pipelineStages.save(s);
  }

  /**
   * Ejecuciones de IA en curso cuya versión esperada ya no coincide con la de la conversación
   * (mismo criterio que MockContainer.findAutomodeConflicts).
   */
  async findAutomodeConflicts(): Promise<
    Array<{ conversationId: string; aiRunId: string; expectedVersion: number; currentVersion: number }>
  > {
    const conflicts: Array<{ conversationId: string; aiRunId: string; expectedVersion: number; currentVersion: number }> = [];
    for (const org of ORGS) {
      for (const run of await this.aiRuns.listRunning(org.id)) {
        const expected = (run.input as { expectedVersion?: unknown } | null)?.expectedVersion;
        if (typeof expected !== "number") continue;
        const conv: Conversation | null = await this.conversations.findById(run.conversationId!, org.id);
        if (conv && conv.version !== expected) {
          conflicts.push({ conversationId: conv.id, aiRunId: run.id, expectedVersion: expected, currentVersion: conv.version });
        }
      }
    }
    return conflicts;
  }
}

/**
 * Abre (o reutiliza) la base PGlite, aplica las migraciones y devuelve el contenedor live.
 * Sin base, la base vive en memoria. Las consultas de negocio exigen organización: los
 * repositorios la piden como argumento y `withTenant` rechaza una organización no válida.
 */
export async function createLiveContainer(options: LiveContainerOptions): Promise<LiveContainer> {
  if (!options.secrets) {
    throw new Error("createLiveContainer: falta el puerto de secretos (secrets)");
  }
  if (options.databaseUrl) {
    throw new Error(
      "createLiveContainer: databaseUrl requiere el driver de Neon, que llega en E12. Usa pglite en este entorno.",
    );
  }
  const owned = options.pglite === undefined || typeof options.pglite === "string";
  const client: DbClient =
    typeof options.pglite === "object" ? options.pglite : await openDatabase(options.pglite);
  await migrateDatabase(client.db);
  return new LiveContainer(client, owned, options);
}
