import { DrizzleVoiceNoteQueue } from "./voice-note-queue";
// Contenedor live (E5): la misma forma que MockContainer (packages/mock/src/container.ts), con
// repositorios Drizzle sobre PGlite y RLS activo. Los adaptadores no-DB (canal, LLM, datos,
// realtime, jobs, secretos y reloj) son los simulados de @agency/mock; el reloj de este contenedor
// es el real salvo que se pase otro. Ver docs/decisions/e5-base-de-datos.md, sección 8.
import { randomUUID } from "node:crypto";
import {
  CHANNEL_UNAVAILABLE,
} from "@agency/core";
import type {
  AiBudgetPort,
  SendContext,
  TxRepos,
  UnitOfWork,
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
  SecretsAdminPort,
  SegmentRepository,
  StageChangeRepository,
  PipelineStage,
} from "@agency/core";
import type { ChannelCapabilities, ChannelProvider, OutboundMessageV1 } from "@agency/contracts";
import { BaileysGatewayChannel, type GatewayCommandStore } from "@agency/channel-baileys-client";

/** Política del barrido de comandos sin acuse, reexportada para la web (cron). */
export { GATEWAY_DELIVERED_TIMEOUT_MS, reapStaleDeliveredCommands } from "@agency/channel-baileys-client";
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
import { and, eq, sql } from "drizzle-orm";
import {
  type Db,
  type DbClient,
  openDatabase,
  openPostgres,
  withTenant,
} from "./connection";
import { migrateDatabase } from "./migrate";
import { DisabledSimulatedLLM, UnavailableDataSource, UnavailableDocumentSearch } from "./real-mode-ports";
import * as schema from "./schema";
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
import { DrizzleSecretsPort } from "./secrets-port";
import { TxHistoryMessages } from "./history-tx";
import { createHistoryImportState, type DrizzleHistoryImportState } from "./history-import-state";
import { DrizzleMediaObjects } from "./media-objects-port";
import { createHistoryRepository, type DrizzleHistoryRepository } from "./history-repo";
import { InstanceRepository } from "./instance-repo";
import { PeopleRepository } from "./people-repo";
import { GatewayRepository, type GatewayCommandStoreDb } from "./gateway-repo";
import { DeviceCodeRepository } from "./device-code-repo";

/** Canal simulado que usa el contenedor: el de mock más la ventana de atención de inbound. */
export type LiveChannel = ChannelPort & {
  recordInbound(conversationId: string, at: Date): void;
};

/** Resultado de enviar por un canal: el del simulador o el del canal Baileys (mismo contrato Result). */
type RoutedSendResult = Awaited<ReturnType<SimulatedChannel["send"]>>;

/**
 * Canal por defecto del contenedor live. `route` decide por conversación: devuelve el resultado del
 * canal real, o null para dejar el envío al simulador.
 */
class RoutedChannel extends SimulatedChannel {
  constructor(
    simulatedOptions: ConstructorParameters<typeof SimulatedChannel>[0],
    private readonly route: (msg: OutboundMessageV1, ctx: SendContext) => Promise<RoutedSendResult | null>,
    /** Modo real: sin adaptador real el envío falla con "canal no disponible"; nunca pasa al simulador. */
    private readonly realMode: boolean,
  ) {
    super(simulatedOptions);
  }

  override async send(msg: OutboundMessageV1, ctx: SendContext): Promise<RoutedSendResult> {
    const routed = await this.route(msg, ctx);
    if (routed) return routed;
    if (this.realMode) {
      return { ok: false, error: { code: CHANNEL_UNAVAILABLE, message: "canal no disponible", retryable: false } };
    }
    return super.send(msg, ctx);
  }
}


export interface LiveContainerOptions {
  /**
   * Base PGlite: una ruta (base en disco) o una conexión ya abierta. Sin valor, base en memoria.
   * Con conexión ya abierta el contenedor no la cierra.
   */
  pglite?: string | DbClient;
  /**
   * URL de Postgres (Neon o docker-compose local). Abre una conexión que el contenedor cierra al
   * cerrarse. No se combina con `pglite`.
   */
  databaseUrl?: string;
  clock?: Clock;
  ids?: IdGenerator;
  /**
   * Puerto de secretos. Con `masterKey` se usa el real (`DrizzleSecretsPort`, cifrado sobre la base) y
   * este campo no hace falta. Sin `masterKey`, es obligatorio: el de desarrollo (DevSecretsPort) usa
   * una clave fija y no debe elegirse en silencio.
   */
  secrets?: SecretsPort;
  /** Clave maestra de 32 bytes (ENCRYPTION_MASTER_KEY decodificada). Activa el puerto real de secretos. */
  masterKey?: Buffer;
  channel?: LiveChannel;
  llm?: LLMPort;
  jobs?: JobPort;
  realtime?: RealtimePort;
  documents?: DocumentSearchPort;
  dataSource?: DataSourcePort;
  /**
   * Modo real (DATA_MODE=live): ningún simulador responde por el contenedor. Los envíos sin adaptador
   * fallan con CHANNEL_UNAVAILABLE; la IA, la búsqueda de documentos y la fuente de datos usan los
   * adaptadores de real-mode-ports si no se pasa un proveedor real. Sin esta opción (pruebas y
   * fixtures) se mantienen los simuladores.
   */
  realMode?: boolean;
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
  /** Unidad de trabajo: cada `run` abre una transacción y da repositorios ligados a ella. */
  readonly uow: UnitOfWork<TxRepos>;
  /** Progreso e órdenes de la importación de historial por canal (HistoryImportPort). */
  readonly historyImport: DrizzleHistoryImportState;
  /** Lectura para la reconciliación cola ↔ base del gateway (verifyChatsForGateway). */
  readonly historyRepo: DrizzleHistoryRepository;
  /** Registro de medios en media_objects (MediaObjectPort del núcleo). */
  readonly mediaObjects: DrizzleMediaObjects;
  /** Cola de transcripción de notas de voz (estado dentro de messages.content). */
  readonly voiceNotes: DrizzleVoiceNoteQueue;

  readonly channel: LiveChannel;
  readonly realtime: RealtimePort;
  readonly jobs: JobPort;
  readonly llm: LLMPort;
  readonly documents: DocumentSearchPort;
  readonly dataSource: DataSourcePort;
  readonly secretsPort: SecretsPort;
  /** Administración de secretos (escritura y metadatos). Null si el contenedor no tiene clave maestra. */
  readonly secretsAdmin: SecretsAdminPort | null;
  /** Estado de instalación, datos de instancia, canales y perfiles de IA (packages/db/src/instance-repo.ts). */
  readonly instance: InstanceRepository;
  /** Personas de la instancia: operadores, contraseña temporal y restablecimiento (packages/db/src/people-repo.ts). */
  readonly people: PeopleRepository;
  /** Gateways Baileys: alta, latidos, salud y QR (packages/db/src/gateway-repo.ts). */
  readonly gateways: GatewayRepository;
  /** Códigos de dispositivo del gateway para el alta sin copiar secretos (ADR-017). */
  readonly deviceCodes: DeviceCodeRepository;
  /** Cola de comandos de envío hacia los gateways (implementa GatewayCommandStore). */
  readonly gatewayCommands: GatewayCommandStoreDb;
  /** Canal Baileys para envíos por WhatsApp no oficial. Null hasta que se necesite (se crea bajo demanda). */
  baileysChannel: BaileysGatewayChannel | null;
  readonly clock: Clock;
  readonly ids: IdGenerator;

  private readonly ownsDb: boolean;

  constructor(
    readonly client: DbClient,
    ownsDb: boolean,
    options: Omit<LiveContainerOptions, "pglite" | "databaseUrl" | "secrets"> & { secrets: SecretsPort; masterKey?: Buffer },
  ) {
    this.ownsDb = ownsDb;
    // Reloj e ids: sin valor, el reloj del sistema y UUID aleatorios (producción). Un replay los inyecta (D108).
    this.clock = options.clock ?? { now: () => new Date() };
    this.ids = options.ids ?? { next: () => randomUUID() };
    const repos: DrizzleRepositories = createRepositories(client.db, options.ids);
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
    this.historyImport = createHistoryImportState(client.db);
    this.historyRepo = createHistoryRepository(client.db, { clock: this.clock, ids: this.ids });
    this.mediaObjects = new DrizzleMediaObjects(createHistoryRepository(client.db, { clock: this.clock, ids: this.ids }));
    this.voiceNotes = new DrizzleVoiceNoteQueue(client.db);
    this.uow = crearUnidadDeTrabajo(client, options.ids);

    const simulated = {
      capabilities: CHANNELS[0]!.capabilities as ChannelCapabilities,
      sendDelayMs: 300,
      failRate: 0,
      permanentFailRate: 0,
      unknownRate: 0,
      outcomes: [],
      clock: this.clock,
    };
    // Sin canal explícito, el envío se enruta por el proveedor de la conversación (ver RoutedChannel):
    // así un hilo de WhatsApp nunca se marca como enviado por el simulador.
    const realMode = options.realMode === true;
    this.channel =
      options.channel ??
      new RoutedChannel(new SimulatedChannel(simulated), (msg, ctx) => this.routeSend(msg, ctx), realMode);
    this.realtime = options.realtime ?? new InProcessRealtime();
    this.jobs = options.jobs ?? new InProcessJobPort();
    // En modo real, un proveedor simulado (o ausente) se reemplaza por el adaptador de real-mode-ports.
    this.llm =
      realMode && (!options.llm || options.llm instanceof SimulatedLLM)
        ? new DisabledSimulatedLLM()
        : (options.llm ?? new SimulatedLLM({ scenario: "default", slowMs: 0, error: false }));
    this.documents =
      realMode && (!options.documents || options.documents instanceof SimulatedDocumentSearch)
        ? new UnavailableDocumentSearch()
        : (options.documents ?? new SimulatedDocumentSearch());
    this.dataSource =
      realMode && (!options.dataSource || options.dataSource instanceof SimulatedDataSource)
        ? new UnavailableDataSource()
        : (options.dataSource ?? new SimulatedDataSource({ clock: this.clock, stale: false }));
    this.secretsPort = options.secrets;
    const real = options.masterKey ? new DrizzleSecretsPort(client.db, options.masterKey) : null;
    this.secretsAdmin = real;
    this.instance = new InstanceRepository(client.db, this.ids);
    this.people = new PeopleRepository(client.db, this.ids);
    this.gateways = new GatewayRepository(client.db);
    this.deviceCodes = new DeviceCodeRepository(client.db);
    this.gatewayCommands = this.gateways.commandStore();
    this.baileysChannel = null;
  }

  /** Cierra la base solo si la abrió este contenedor. */
  async close(): Promise<void> {
    if (this.ownsDb) await this.client.close();
  }

  /**
   * Envío del contenedor por defecto: las conversaciones `baileys-gateway` van al canal Baileys, que
   * solo marca `sent` con el id que acusa el gateway. El resto sigue en el simulador (demo y fixtures).
   */
  private async routeSend(msg: OutboundMessageV1, ctx: SendContext): Promise<RoutedSendResult | null> {
    const provider = await this.conversationProvider(ctx.organizationId, ctx.conversationId);
    if (provider !== "baileys-gateway") return null;
    const baileys = this.getChannelFor("baileys-gateway");
    if (!baileys) return null;
    return baileys.send(msg, ctx) as Promise<RoutedSendResult>;
  }

  /** Proveedor del canal de una conversación, o null si no existe en la organización. */
  private async conversationProvider(organizationId: string, conversationId: string): Promise<string | null> {
    return withTenant(this.client.db, organizationId, async (tx) => {
      const [row] = await tx
        .select({ provider: schema.channels.provider })
        .from(schema.conversations)
        .innerJoin(schema.channels, eq(schema.channels.id, schema.conversations.channelId))
        .where(and(eq(schema.conversations.id, conversationId), eq(schema.conversations.organizationId, organizationId)))
        .limit(1);
      return row?.provider ?? null;
    });
  }

  /**
   * Devuelve el canal de envío para el proveedor indicado. `baileys-gateway` devuelve el canal
   * Baileys (creado bajo demanda con el store de comandos de la base y un resolveTarget que consulta
   * contact_identities); cualquier otro proveedor devuelve el canal por defecto (`channel`) si su id
   * coincide, o null si no lo gestiona este contenedor. El canal simulado sigue siendo el default
   * cuando no hay gateway Baileys.
   */
  getChannelFor(provider: ChannelProvider): ChannelPort | null {
    if (provider === "baileys-gateway") {
      if (!this.baileysChannel) {
        this.baileysChannel = createBaileysChannel({
          client: this.client,
          store: this.gatewayCommands,
          clock: this.clock,
        });
      }
      return this.baileysChannel;
    }
    if (this.channel.id === provider) return this.channel;
    return null;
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

  /**
   * Conversaciones y registro de su último inbound en el canal (ventana de atención). Reemplaza cada fila entera, con su
   * control (D99): save() no escribe el control de una fila existente (D97).
   */
  async seedConversations(conversations: ConversationFixture[]): Promise<void> {
    for (const conversation of conversations) {
      await this.conversations.sembrar(conversation);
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
 * Unidad de trabajo sobre una base: cada `run` abre una transacción y da repositorios ligados a ella. Es la única vía de
 * escritura de los casos de uso (R6): el contenedor en vivo y las etapas de mantenimiento la usan igual.
 */
export function crearUnidadDeTrabajo(client: DbClient, ids?: IdGenerator): UnitOfWork<TxRepos> {
  return {
    run: (fn) => client.db.transaction((tx) => fn(toTxRepos(createRepositories(tx as Db, ids), tx as Db))),
  };
}

/** Repositorios que ven los casos de uso dentro de una unidad de trabajo (ver TxRepos en core). */
function toTxRepos(repos: DrizzleRepositories, tx: Db): TxRepos {
  return {
    historyMessages: new TxHistoryMessages(tx),
    conversations: repos.conversations,
    messages: repos.messages,
    receipts: repos.receipts,
    outbox: repos.outbox,
    inboundEvents: repos.inboundEvents,
    contacts: repos.contacts,
    contactIdentities: repos.contactIdentities,
    catalog: repos.catalog,
    quotes: repos.quotes,
    aiDrafts: repos.aiDrafts,
  };
}

/** Opciones para crear un canal Baileys cuyo resolveTarget consulta contact_identities en la base. */
export interface CreateBaileysChannelOptions {
  client: DbClient;
  store: GatewayCommandStore;
  clock: Clock;
  ackTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Instancia un `BaileysGatewayChannel` cuyo `resolveTarget` resuelve la conversación a su destino de
 * WhatsApp desde la base: canal de la conversación -> gateway activo (`online`) de ese canal ->
 * `contact_identities` (channel_id + contact_id) como jid. Devuelve null si no hay target.
 */
export function createBaileysChannel(options: CreateBaileysChannelOptions): BaileysGatewayChannel {
  const { client, store, clock, ackTimeoutMs, pollIntervalMs, sleep } = options;
  return new BaileysGatewayChannel({
    store,
    clock,
    ...(ackTimeoutMs !== undefined ? { ackTimeoutMs } : {}),
    ...(pollIntervalMs !== undefined ? { pollIntervalMs } : {}),
    ...(sleep !== undefined ? { sleep } : {}),
    resolveTarget: async ({ organizationId, conversationId }) => {
      return withTenant(client.db, organizationId, async (tx) => {
        const [conv] = await tx
          .select({
            channelId: schema.conversations.channelId,
            contactId: schema.conversations.contactId,
            chatJid: schema.conversations.chatJid,
          })
          .from(schema.conversations)
          .where(and(eq(schema.conversations.id, conversationId), eq(schema.conversations.organizationId, organizationId)))
          .limit(1);
        if (!conv || !conv.contactId) return null;
        const [gateway] = await tx
          .select({ id: schema.gateways.id })
          .from(schema.gateways)
          .where(
            and(
              eq(schema.gateways.channelId, conv.channelId),
              eq(schema.gateways.organizationId, organizationId),
              eq(schema.gateways.status, "online"),
            ),
          )
          .limit(1);
        if (!gateway) return null;
        const [identity] = await tx
          .select({ externalId: schema.contactIdentities.externalId })
          .from(schema.contactIdentities)
          .where(and(eq(schema.contactIdentities.channelId, conv.channelId), eq(schema.contactIdentities.contactId, conv.contactId)))
          // El número de teléfono antes que el @lid alternativo: el envío debe ir por el número si existe.
          .orderBy(sql`${schema.contactIdentities.externalId} like '%@lid'`, schema.contactIdentities.externalId)
          .limit(1);
        // Sin identidad guardada, el JID del hilo (chat_jid, el número o el @lid del chat) es el destino.
        const jid = identity?.externalId ?? conv.chatJid;
        if (!jid) return null;
        return { organizationId, channelId: conv.channelId, gatewayId: gateway.id, jid };
      });
    },
  });
}

/**
 * Abre la base (Postgres si hay `databaseUrl`, PGlite si no), aplica las migraciones y devuelve
 * el contenedor live. Las consultas de negocio exigen organización: los repositorios la piden
 * como argumento y `withTenant` rechaza una organización no válida.
 */
export async function createLiveContainer(options: LiveContainerOptions): Promise<LiveContainer> {
  if (!options.secrets && !options.masterKey) {
    throw new Error("createLiveContainer: falta el puerto de secretos (secrets) o la clave maestra (masterKey)");
  }
  if (options.databaseUrl !== undefined && options.pglite !== undefined) {
    throw new Error("createLiveContainer: usa pglite o databaseUrl, no ambos");
  }
  let client: DbClient;
  let owned: boolean;
  if (options.databaseUrl !== undefined) {
    client = openPostgres(options.databaseUrl);
    owned = true;
  } else if (typeof options.pglite === "object") {
    client = options.pglite;
    owned = false;
  } else {
    client = await openDatabase(options.pglite);
    owned = true;
  }
  try {
    await migrateDatabase(client);
  } catch (error) {
    if (owned) await client.close();
    throw error;
  }
  // Con clave maestra, el puerto de secretos es el real sobre esta base (la conexión del contenedor).
  const secrets = options.masterKey ? new DrizzleSecretsPort(client.db, options.masterKey) : options.secrets!;
  return new LiveContainer(client, owned, { ...options, secrets });
}
