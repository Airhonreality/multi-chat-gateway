import type {
  Clock,
  ConversationRepository,
  MessageRepository,
  MessageReceiptRepository,
  OutboxRepository,
  InboundEventRepository,
  ContactRepository,
  AiRunRepository,
  AiDraftRepository,
  CatalogRepository,
  ProjectRepository,
  PipelineStageRepository,
  SecretRepository,
  QuoteRepository,
  AiDraftReads,
  AuditEntry,
  AuditRepository,
  ContactSearchHit,
  CrmContactRepository,
  ContactSearchQuery,
  Note,
  NoteRepository,
  PipelineStageKind,
  Segment,
  SegmentFilter,
  SegmentRepository,
  StageChangeCommand,
  StageChangeRepository,
  SegmentSubject,
} from "@agency/core";
import {
  compareSearchHits,
  conversationSortAt,
  ganaNombre,
  cursorOf,
  keysetPage,
  matchesSegmentFilter,
  compararBandeja,
  marcaDeEventoGuardado,
  scoreContactMatch,
  type PageRequest,
  type PendingReceipt,
} from "@agency/core";
import type {
  Quote,
  Conversation,
  Message,
  OutboxItem,
  ClaimedOutboxItem,
  InboundEvent,
  Contact,
  AiRun,
  AiDraft,
  CatalogItem,
  Project,
  PipelineStage,
  Secret,
} from "@agency/core";
import type { MessageStatus } from "@agency/contracts";

function uuid(): string {
  return crypto.randomUUID();
}

// Repositorio de conversaciones en memoria

/** Mismo rango que packages/db/src/ultimo-mensaje.ts (D69): una marca fuera de él no cuenta como hora del último mensaje. */
const MARCA_MIN_MS = 1_000_000_000 * 1000;
const MARCA_MAX_EXCLUSIVA_MS = 4_102_444_800 * 1000;

/** La marca si cae en rango; null si no (como fechaContable y sqlSiEnRango en db). */
function enRangoMarca(fecha: Date | null | undefined): Date | null {
  if (!fecha) return null;
  const ms = fecha.getTime();
  return ms >= MARCA_MIN_MS && ms < MARCA_MAX_EXCLUSIVA_MS ? fecha : null;
}

/** La mayor de dos horas, con null como ausencia (como greatest en SQL). */
function mayorFecha(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

export class MemoryConversationRepository implements ConversationRepository {
  private items = new Map<string, Conversation>();

  async findById(id: string, organizationId: string): Promise<Conversation | null> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return null;
    return { ...c };
  }

  /** El modo mock no tiene canal `baileys-gateway`: la proveniencia del canal no se conoce aquí. */
  async channelProviderOf(_id: string, _organizationId: string): Promise<string | null> {
    return null;
  }

  async listPinnedByChannel(organizationId: string, channelId: string): Promise<Conversation[]> {
    return [...this.items.values()]
      .filter((c) => c.organizationId === organizationId && c.channelId === channelId && c.pinnedAt != null)
      .map((c) => ({ ...c }));
  }

  async findByChannelIdentity(
    channelId: string,
    identityId: string,
  ): Promise<Conversation | null> {
    for (const c of this.items.values()) {
      if (c.channelId === channelId && c.identityId === identityId) return { ...c };
    }
    return null;
  }

  /**
   * Como el adaptador real (D97): crea la fila o, si ya existe, actualiza solo la hora del último mensaje (solo sube y
   * dentro de rango, D69), el nombre del chat (solo si gana la regla DP2) y updatedAt. No escribe version, lastSeq,
   * unreadCount, automode, automodeReason, assigneeMembershipId, status ni lastInboundAt.
   */
  async save(conversation: Conversation): Promise<void> {
    const c = this.items.get(conversation.id);
    if (!c) {
      this.items.set(conversation.id, { ...conversation });
      return;
    }
    const candidato = {
      texto: (conversation.chatDisplayName ?? "").trim(),
      rango: conversation.chatDisplayNameRango ?? null,
      marca: conversation.chatDisplayNameMarca ?? null,
    };
    const actual = c.chatDisplayName
      ? { texto: c.chatDisplayName, rango: c.chatDisplayNameRango ?? null, marca: c.chatDisplayNameMarca ?? null }
      : null;
    const nombre = ganaNombre(candidato, actual) ? candidato : null;
    this.items.set(conversation.id, {
      ...c,
      lastMessageAt: mayorFecha(c.lastMessageAt, enRangoMarca(conversation.lastMessageAt)),
      ...(nombre
        ? { chatDisplayName: nombre.texto, chatDisplayNameRango: nombre.rango, chatDisplayNameMarca: nombre.marca }
        : {}),
      updatedAt: conversation.updatedAt,
    });
  }

  /**
   * Reemplaza la fila entera, también sus campos de control. Solo lo usa la siembra de fixtures (D99): el código de
   * producción cambia esos campos con sus operaciones explícitas, nunca con esta.
   */
  async sembrar(conversation: Conversation): Promise<void> {
    this.items.set(conversation.id, { ...conversation });
  }

  /** Hora del último mensaje (C8, D95, D69): solo sube y solo dentro de rango; no toca lo demás de la fila. */
  async avanzarUltimoMensaje(id: string, organizationId: string, instante: Date): Promise<void> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return;
    const valida = enRangoMarca(instante);
    if (!valida) return;
    this.items.set(id, { ...c, lastMessageAt: mayorFecha(c.lastMessageAt, valida) });
  }

  /** Un mensaje del cliente ya reservado: suma la no leída y fija las horas de entrada y del último mensaje (D97). */
  async registrarEntrante(id: string, organizationId: string, entrante: { occurredAt: Date; now: Date }): Promise<void> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return;
    this.items.set(id, {
      ...c,
      unreadCount: c.unreadCount + 1,
      lastInboundAt: mayorFecha(c.lastInboundAt, entrante.occurredAt),
      lastMessageAt: mayorFecha(c.lastMessageAt, enRangoMarca(entrante.occurredAt)),
      status: "open",
      updatedAt: entrante.now,
    });
  }

  /** CAS del seq de la reconciliación: fija lastSeq solo con la versión leída; no mueve version (D97). */
  async setLastSeqIfVersion(id: string, organizationId: string, expectedVersion: number, lastSeq: number): Promise<boolean> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId || c.version !== expectedVersion) return false;
    this.items.set(id, { ...c, lastSeq, updatedAt: new Date() });
    return true;
  }

  /** Asigna el operador (o lo quita con null) sin tocar version, lastSeq, no leídas ni modo (D97). */
  async setAssignee(id: string, organizationId: string, membershipId: string | null): Promise<void> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return;
    this.items.set(id, { ...c, assigneeMembershipId: membershipId, updatedAt: new Date() });
  }

  /** Listado paginado por keyset (conversationSortAt desc, id desc); sin página, todas. */
  async listByOrganization(organizationId: string, page?: PageRequest): Promise<Conversation[]> {
    const rows = [...this.items.values()].filter((c) => c.organizationId === organizationId);
    return keysetPage(rows, (c) => cursorOf(c, conversationSortAt(c)), page).map((c) => ({ ...c }));
  }

  /**
   * Bandeja: sin archivadas, en el orden de compararBandeja (fijados primero). Este adaptador no ve los mensajes, así que no
   * puede ocultar los chats de solo avisos de sistema (sí lo hace la base real, ver DrizzleConversationRepository.listBandeja).
   */
  async listBandeja(organizationId: string): Promise<Conversation[]> {
    const rows = [...this.items.values()].filter((c) => c.organizationId === organizationId && c.archived !== true);
    return rows.sort(compararBandeja).map((c) => ({ ...c }));
  }

  async registrarEstadoChat(
    id: string,
    organizationId: string,
    estado: { pinnedAt?: Date | null; archived?: boolean; waConversationTimestamp?: Date | null; historyState?: "pending" | "importing" | "complete" | "partial" | "paused" | "failed" },
  ): Promise<void> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return;
    this.items.set(id, { ...c, ...estado });
  }

  async incrementSeqAndVersion(
    id: string,
    organizationId: string,
    expectedVersion: number | null,
    automode?: "AI_ON" | null,
  ): Promise<{ lastSeq: number; version: number } | null> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return null;
    if (expectedVersion !== null && c.version !== expectedVersion) return null;
    if (automode === "AI_ON" && c.automode !== "AI_ON") return null;
    c.version += 1;
    c.lastSeq += 1;
    c.updatedAt = new Date();
    this.items.set(id, { ...c });
    return { lastSeq: c.lastSeq, version: c.version };
  }

  async setAutomodeIfVersion(
    id: string,
    organizationId: string,
    expectedVersion: number,
    automode: "AI_ON" | "HUMAN",
    reason: string | null,
  ): Promise<{ version: number } | null> {
    // Comprobación y escritura sin await entre ambas: en un único hilo es atómica.
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return null;
    if (c.version !== expectedVersion) return null;
    const now = new Date();
    const next = { ...c, automode, automodeReason: reason, version: c.version + 1, updatedAt: now };
    this.items.set(id, next);
    return { version: next.version };
  }
}

// Repositorio de mensajes en memoria

export class MemoryMessageRepository implements MessageRepository, MessageReceiptRepository {
  private items = new Map<string, Message>();
  private byConversation = new Map<string, Message[]>();
  /** Recibos a la espera del id de proveedor: organización, wamid y recibo. */
  private pending: Array<{ organizationId: string; providerMessageId: string; receipt: PendingReceipt }> = [];

  async findById(id: string, organizationId: string): Promise<Message | null> {
    const m = this.items.get(id);
    if (!m || m.organizationId !== organizationId) return null;
    return { ...m };
  }

  async findByConversation(
    conversationId: string,
    organizationId: string,
  ): Promise<Message[]> {
    return (this.byConversation.get(conversationId) ?? [])
      .filter((m) => m.organizationId === organizationId)
      .sort((a, b) => a.seq - b.seq);
  }

  /** Idempotente por (conversationId, clientRef): un reintento no crea otra fila. */
  async save(message: Message): Promise<void> {
    const list = this.byConversation.get(message.conversationId) ?? [];
    if (list.some((m) => m.clientRef === message.clientRef)) return;
    this.items.set(message.id, { ...message });
    list.push({ ...message });
    this.byConversation.set(message.conversationId, list);
  }

  async updateStatus(
    id: string,
    organizationId: string,
    status: MessageStatus,
    providerMessageId?: string | null,
    error?: unknown | null,
  ): Promise<void> {
    const m = this.items.get(id);
    if (!m || m.organizationId !== organizationId) return;
    m.status = status;
    if (providerMessageId !== undefined) m.providerMessageId = providerMessageId;
    if (error !== undefined) m.error = error;
    this.items.set(id, { ...m });
    // findByConversation lee de la lista por conversación: debe ver el mismo cambio.
    const list = this.byConversation.get(m.conversationId) ?? [];
    const index = list.findIndex((x) => x.id === id);
    if (index >= 0) list[index] = { ...m };
  }

  /** Conciliación de recibos: busca por id de proveedor (wamid) dentro de la organización. */
  async findByProviderMessageId(providerMessageId: string, organizationId: string): Promise<Message | null> {
    for (const m of this.items.values()) {
      if (m.providerMessageId === providerMessageId && m.organizationId === organizationId) return { ...m };
    }
    return null;
  }

  /** En memoria no hay concurrencia entre escrituras (un solo hilo): el bloqueo no hace nada. */
  async lockProviderMessageId(): Promise<void> {}

  /** Idempotente por (organización, wamid, estado), igual que la tabla pending_receipts. */
  async recordPending(organizationId: string, providerMessageId: string, receipt: PendingReceipt): Promise<void> {
    const exists = this.pending.some(
      (p) =>
        p.organizationId === organizationId &&
        p.providerMessageId === providerMessageId &&
        p.receipt.status === receipt.status,
    );
    if (!exists) this.pending.push({ organizationId, providerMessageId, receipt: { ...receipt } });
  }

  /** Devuelve y quita los recibos pendientes del wamid, ordenados por occurredAt. */
  async takePending(organizationId: string, providerMessageId: string): Promise<PendingReceipt[]> {
    const taken = this.pending.filter(
      (p) => p.organizationId === organizationId && p.providerMessageId === providerMessageId,
    );
    this.pending = this.pending.filter((p) => !taken.includes(p));
    return taken
      .map((p) => ({ ...p.receipt }))
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  }

  /** Aplica estado, marcas de tiempo y error de un recibo. Sin lógica de transición: la decide core. */
  async applyReceipt(
    id: string,
    organizationId: string,
    patch: { status: MessageStatus; deliveredAt: Date | null; readAt: Date | null; error: unknown | null },
  ): Promise<void> {
    const m = this.items.get(id);
    if (!m || m.organizationId !== organizationId) return;
    const updated: Message = { ...m, ...patch };
    this.items.set(id, updated);
    const list = this.byConversation.get(m.conversationId) ?? [];
    const index = list.findIndex((x) => x.id === id);
    if (index >= 0) list[index] = { ...updated };
  }
}

// Repositorio de outbox en memoria

export class MemoryOutboxRepository implements OutboxRepository {
  private items = new Map<string, OutboxItem>();

  /** El reloj del contenedor decide cuándo vence `nextAttemptAt` (backoff simulable). */
  constructor(private readonly clock: Clock = { now: () => new Date() }) {}

  async claimPending(
    limit: number,
    claimedBy: string,
    ttlSeconds: number,
  ): Promise<ClaimedOutboxItem[]> {
    const now = this.clock.now();
    // Mismo criterio que Postgres: pendientes/reintentos vencidos, y leases de claimed ya vencidos (proceso caído).
    const candidates: OutboxItem[] = [];
    for (const item of this.items.values()) {
      const pendiente = (item.status === "pending" || item.status === "retry") && item.nextAttemptAt <= now;
      const leaseVencido = item.status === "claimed" && item.claimedUntil !== null && item.claimedUntil <= now;
      if (pendiente || leaseVencido) candidates.push(item);
    }
    candidates.sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime());
    const claimed = candidates.slice(0, limit);
    const claimedUntil = new Date(now.getTime() + ttlSeconds * 1000);
    return claimed.map((item) => {
      const leaseRecovered = item.status === "claimed";
      item.status = "claimed";
      item.claimedBy = claimedBy;
      item.claimedUntil = claimedUntil;
      this.items.set(item.id, { ...item });
      return { ...item, leaseRecovered };
    });
  }

  /** Conteo por estado para la pantalla de salud. Solo lectura. */
  async countByStatus(): Promise<Record<OutboxItem["status"], number>> {
    const counts: Record<OutboxItem["status"], number> = { pending: 0, claimed: 0, done: 0, retry: 0, dead: 0 };
    for (const item of this.items.values()) counts[item.status] += 1;
    return counts;
  }

  async markDone(id: string): Promise<void> {
    const item = this.items.get(id);
    if (!item) return;
    item.status = "done";
    item.updatedAt = new Date();
    this.items.set(id, { ...item });
  }

  async markRetry(
    id: string,
    nextAttemptAt: Date,
    error?: unknown | null,
  ): Promise<void> {
    const item = this.items.get(id);
    if (!item) return;
    item.status = "retry";
    item.nextAttemptAt = nextAttemptAt;
    item.attempts += 1;
    item.lastError = error ?? null;
    item.claimedBy = null;
    item.claimedUntil = null;
    this.items.set(id, { ...item });
  }

  async markDead(id: string, error?: unknown | null): Promise<void> {
    const item = this.items.get(id);
    if (!item) return;
    item.status = "dead";
    item.lastError = error ?? null;
    item.claimedBy = null;
    item.claimedUntil = null;
    item.updatedAt = new Date();
    this.items.set(id, { ...item });
  }

  /** Idempotente por (kind, dedupeKey): devuelve el id existente si ya hay un item. */
  async insert(
    item: Omit<OutboxItem, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    for (const existing of this.items.values()) {
      if (existing.kind === item.kind && existing.dedupeKey === item.dedupeKey) {
        return existing.id;
      }
    }
    const id = uuid();
    const now = new Date();
    const full: OutboxItem = {
      ...item,
      id,
      createdAt: now,
      updatedAt: now,
      claimedBy: null,
      claimedUntil: null,
      lastError: null,
    };
    this.items.set(id, full);
    return id;
  }
}

// Repositorio de eventos inbound en memoria

export class MemoryInboundEventRepository implements InboundEventRepository {
  private items = new Map<string, InboundEvent>();
  private byChannelEvent = new Map<string, string>();

  async insertIdempotent(
    event: Omit<InboundEvent, "id" | "receivedAt" | "attempts" | "lastError">,
  ): Promise<{ inserted: boolean; id: string }> {
    const key = `${event.channelId}:${event.providerEventId}`;
    if (this.byChannelEvent.has(key)) {
      const id = this.byChannelEvent.get(key)!;
      return { inserted: false, id };
    }
    const id = uuid();
    const now = new Date();
    const full: InboundEvent = {
      ...event,
      id,
      receivedAt: now,
      processedAt: null,
      attempts: 0,
      lastError: null,
    };
    this.items.set(id, full);
    this.byChannelEvent.set(key, id);
    return { inserted: true, id };
  }

  async markProcessed(id: string): Promise<void> {
    const e = this.items.get(id);
    if (!e) return;
    e.processedAt = new Date();
    this.items.set(id, { ...e });
  }

  async findUnprocessed(olderThanMinutes: number): Promise<InboundEvent[]> {
    const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);
    return [...this.items.values()].filter(
      (e) => e.processedAt === null && e.receivedAt < cutoff,
    );
  }

  async marcasDeOcurrencia(organizationId: string, providerEventIds: readonly string[]): Promise<Map<string, Date>> {
    const buscados = new Set(providerEventIds);
    const marcas = new Map<string, Date>();
    for (const e of this.items.values()) {
      if (e.organizationId !== organizationId || !buscados.has(e.providerEventId)) continue;
      const marca = marcaDeEventoGuardado(e.payloadRaw);
      if (marca) marcas.set(e.providerEventId, marca);
    }
    return marcas;
  }
}

// Repositorio de contactos en memoria

export class MemoryContactRepository implements ContactRepository {
  /** Público solo para que los repositorios CRM del mock compartan el almacén. */
  readonly items = new Map<string, Contact>();

  async findById(id: string, organizationId: string): Promise<Contact | null> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return null;
    return { ...c };
  }

  async findByPhoneE164(phoneE164: string, organizationId: string): Promise<Contact | null> {
    for (const c of this.items.values()) {
      if (c.organizationId === organizationId && c.phoneE164 === phoneE164) return { ...c };
    }
    return null;
  }

  async upsert(contact: Contact): Promise<void> {
    this.items.set(contact.id, { ...contact });
  }
}

// Repositorio de AI runs en memoria

export class MemoryAiRunRepository implements AiRunRepository {
  private items = new Map<string, AiRun>();

  async create(run: Omit<AiRun, "id" | "createdAt">): Promise<string> {
    const id = uuid();
    const now = new Date();
    const full: AiRun = {
      ...run,
      id,
      createdAt: now,
    };
    this.items.set(id, full);
    return id;
  }

  async finish(
    id: string,
    patch: Partial<
      Pick<
        AiRun,
        | "output"
        | "status"
        | "error"
        | "finishedAt"
        | "latencyMs"
        | "inputTokens"
        | "outputTokens"
        | "costMicroUsd"
      >
    >,
  ): Promise<void> {
    const run = this.items.get(id);
    if (!run) return;
    Object.assign(run, patch);
    if (patch.status) run.finishedAt = new Date();
    this.items.set(id, { ...run });
  }

  /** Helper de mock: ejecuciones en curso de una organización. */
  async listRunning(organizationId: string): Promise<AiRun[]> {
    return [...this.items.values()]
      .filter((r) => r.organizationId === organizationId && r.status === "running")
      .map((r) => ({ ...r }));
  }
}

// Repositorio de AI drafts en memoria

export class MemoryAiDraftRepository implements AiDraftRepository, AiDraftReads {
  private items = new Map<string, AiDraft>();

  async create(draft: Omit<AiDraft, "id" | "createdAt">): Promise<string> {
    const id = uuid();
    const now = new Date();
    const full: AiDraft = { ...draft, id, createdAt: now };
    this.items.set(id, full);
    return id;
  }

  async updateStatus(
    id: string,
    status: string,
    decidedBy?: string | null,
  ): Promise<void> {
    const d = this.items.get(id);
    if (!d) return;
    d.status = status;
    d.decidedByMembershipId = decidedBy ?? null;
    d.decidedAt = decidedBy ? new Date() : null;
    this.items.set(id, { ...d });
  }

  /** Lectura para los casos de uso (AiDraftReads). */
  async findById(id: string, organizationId: string): Promise<AiDraft | null> {
    const d = this.items.get(id);
    if (!d || d.organizationId !== organizationId) return null;
    return { ...d };
  }

  /** Borradores de una conversación, del más reciente al más antiguo; keyset si hay página. */
  async listByConversation(conversationId: string, organizationId: string, page?: PageRequest): Promise<AiDraft[]> {
    const rows = [...this.items.values()].filter(
      (d) => d.conversationId === conversationId && d.organizationId === organizationId,
    );
    return keysetPage(rows, (d) => cursorOf(d, d.createdAt), page).map((d) => ({ ...d }));
  }
}

// Repositorio de cotizaciones en memoria (no forma parte de ApplicationPorts)

export class MemoryQuoteRepository implements QuoteRepository {
  private items = new Map<string, Quote>();

  async save(quote: Quote): Promise<void> {
    this.items.set(quote.id, { ...quote, lines: quote.lines.map((l) => ({ ...l })) });
  }

  async findById(id: string, organizationId: string): Promise<Quote | null> {
    const q = this.items.get(id);
    if (!q || q.organizationId !== organizationId) return null;
    return { ...q, lines: q.lines.map((l) => ({ ...l })) };
  }
}

// Repositorio de catalogo en memoria

export class MemoryCatalogRepository implements CatalogRepository {
  private items = new Map<string, CatalogItem>();

  async search(
    organizationId: string,
    query: string,
    limit: number = 10,
  ): Promise<CatalogItem[]> {
    const q = query.toLowerCase();
    return [...this.items.values()]
      .filter(
        (i) =>
          i.organizationId === organizationId &&
          (i.name.toLowerCase().includes(q) ||
            i.sku?.toLowerCase().includes(q) ||
            i.category?.toLowerCase().includes(q)),
      )
      .slice(0, limit);
  }

  async getById(id: string, organizationId: string): Promise<CatalogItem | null> {
    const i = this.items.get(id);
    if (!i || i.organizationId !== organizationId) return null;
    return { ...i };
  }

  async upsert(item: Omit<CatalogItem, "updatedAt">): Promise<void> {
    this.items.set(item.id, { ...item, updatedAt: new Date() });
  }
}

// Repositorio de proyectos en memoria

export class MemoryProjectRepository implements ProjectRepository {
  /** Público solo para que los repositorios CRM del mock compartan el almacén. */
  readonly items = new Map<string, Project>();

  async listByOrganization(organizationId: string): Promise<Project[]> {
    return [...this.items.values()].filter((p) => p.organizationId === organizationId);
  }

  async save(project: Project): Promise<void> {
    this.items.set(project.id, { ...project });
  }
}

// Repositorio de etapas de pipeline en memoria

export class MemoryPipelineStageRepository implements PipelineStageRepository {
  private items = new Map<string, PipelineStage>();

  async listByOrganization(organizationId: string): Promise<PipelineStage[]> {
    return [...this.items.values()]
      .filter((s) => s.organizationId === organizationId)
      .sort((a, b) => a.position - b.position);
  }

  /** Helper de mock para sembrar etapas. */
  async upsert(stage: PipelineStage): Promise<void> {
    this.items.set(stage.id, { ...stage });
  }
}

// Repositorio de secretos en memoria

export class MemorySecretRepository implements SecretRepository {
  private items = new Map<string, Secret>();

  async getByName(
    organizationId: string,
    name: string,
  ): Promise<Secret | null> {
    for (const s of this.items.values()) {
      if (s.organizationId === organizationId && s.name === name) {
        return { ...s };
      }
    }
    return null;
  }

  async save(
    secret: Omit<Secret, "id" | "createdAt">,
  ): Promise<string> {
    const id = uuid();
    const now = new Date();
    const full: Secret = {
      ...secret,
      id,
      created_at: now,
      rotated_at: null,
      revoked_at: null,
    } as unknown as Secret;
    this.items.set(id, full);
    return id;
  }
}

// ---------------------------------------------------------------------------
// CRM comercial (packages/core/src/crm/ports.ts)
// ---------------------------------------------------------------------------

/** Auditoría en memoria. Solo se añade: un registro no se modifica ni se borra. */
export class MemoryAuditRepository implements AuditRepository {
  private items: AuditEntry[] = [];

  async append(entry: AuditEntry): Promise<void> {
    this.items.push({ ...entry });
  }

  async listByEntity(organizationId: string, entityType: string, entityId: string): Promise<AuditEntry[]> {
    return this.items
      .filter((e) => e.organizationId === organizationId && e.entityType === entityType && e.entityId === entityId)
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
      .map((e) => ({ ...e }));
  }
}

export class MemoryNoteRepository implements NoteRepository {
  private items = new Map<string, Note>();

  async add(note: Note): Promise<void> {
    this.items.set(note.id, { ...note });
  }

  async listByContact(organizationId: string, contactId: string, limit: number): Promise<Note[]> {
    return [...this.items.values()]
      .filter((n) => n.organizationId === organizationId && n.contactId === contactId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
      .slice(0, limit)
      .map((n) => ({ ...n }));
  }
}

export class MemorySegmentRepository implements SegmentRepository {
  private items = new Map<string, Segment>();

  async list(organizationId: string): Promise<Segment[]> {
    return [...this.items.values()]
      .filter((s) => s.organizationId === organizationId)
      .sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1))
      .map((s) => ({ ...s, filter: { ...s.filter } }));
  }

  async findById(id: string, organizationId: string): Promise<Segment | null> {
    const s = this.items.get(id);
    return s && s.organizationId === organizationId ? { ...s, filter: { ...s.filter } } : null;
  }

  async save(segment: Segment): Promise<void> {
    const prev = this.items.get(segment.id);
    this.items.set(segment.id, { ...segment, filter: { ...segment.filter }, updatedAt: segment.updatedAt, createdAt: prev?.createdAt ?? segment.createdAt });
  }

  async saveCount(id: string, organizationId: string, memberCount: number, computedAt: Date): Promise<void> {
    const s = this.items.get(id);
    if (!s || s.organizationId !== organizationId) return;
    this.items.set(id, { ...s, memberCount, computedAt });
  }
}

/** Cambio de etapa: la fila y la auditoría se escriben en el mismo paso síncrono (atómico en memoria). */
export class MemoryStageChangeRepository implements StageChangeRepository {
  constructor(
    private readonly contacts: MemoryContactRepository,
    private readonly projects: MemoryProjectRepository,
    private readonly audit: MemoryAuditRepository,
  ) {}

  async applyStageChange(change: StageChangeCommand): Promise<boolean> {
    if (change.target.kind === "contact") {
      const c = this.contacts.items.get(change.target.contactId);
      if (!c || c.organizationId !== change.organizationId || (c.stageId ?? null) !== change.expectedStageId) {
        return false;
      }
      this.contacts.items.set(c.id, {
        ...c,
        stageId: change.nextStageId,
        segment: change.nextSegment ?? c.segment,
        updatedAt: change.at,
      });
    } else {
      const p = this.projects.items.get(change.target.projectId);
      if (!p || p.organizationId !== change.organizationId || (p.stageId ?? null) !== change.expectedStageId) {
        return false;
      }
      this.projects.items.set(p.id, { ...p, stageId: change.nextStageId, updatedAt: change.at });
    }
    await this.audit.append(change.audit);
    return true;
  }
}

/** Contactos con búsqueda y filtros de segmento en memoria. Mismas reglas que packages/db. */
export class MemoryCrmContactRepository implements CrmContactRepository {
  constructor(
    private readonly contacts: MemoryContactRepository,
    private readonly stages: MemoryPipelineStageRepository,
  ) {}

  async setTags(organizationId: string, contactId: string, tags: string[]): Promise<boolean> {
    const c = this.contacts.items.get(contactId);
    if (!c || c.organizationId !== organizationId) return false;
    this.contacts.items.set(contactId, { ...c, tags: [...tags] });
    return true;
  }

  async setOwner(organizationId: string, contactId: string, membershipId: string | null): Promise<boolean> {
    const c = this.contacts.items.get(contactId);
    if (!c || c.organizationId !== organizationId) return false;
    this.contacts.items.set(contactId, { ...c, ownerMembershipId: membershipId });
    return true;
  }

  async search(organizationId: string, query: ContactSearchQuery): Promise<ContactSearchHit[]> {
    const stageById = await this.stageIndex(organizationId);
    const hits: ContactSearchHit[] = [];
    for (const c of this.orgContacts(organizationId)) {
      const stage = c.stageId ? stageById.get(c.stageId) : undefined;
      const score = scoreContactMatch(query.text, {
        displayName: c.displayName,
        phoneE164: c.phoneE164,
        tags: c.tags,
        stageName: stage?.name ?? null,
      });
      if (score === 0) continue;
      hits.push({
        contactId: c.id,
        displayName: c.displayName,
        phoneE164: c.phoneE164,
        segment: c.segment as ContactSearchHit["segment"],
        stageId: stage?.id ?? null,
        stageName: stage?.name ?? null,
        stageKind: (stage?.kind as PipelineStageKind | undefined) ?? null,
        score,
      });
    }
    return hits.sort(compareSearchHits).slice(0, query.limit);
  }

  async countMatching(organizationId: string, filter: SegmentFilter): Promise<number> {
    return (await this.matching(organizationId, filter)).length;
  }

  async listMatching(organizationId: string, filter: SegmentFilter, limit: number): Promise<Contact[]> {
    return (await this.matching(organizationId, filter))
      .sort((a, b) => (a.displayName === b.displayName ? (a.id < b.id ? -1 : 1) : a.displayName < b.displayName ? -1 : 1))
      .slice(0, limit)
      .map((c) => ({ ...c }));
  }

  private orgContacts(organizationId: string) {
    return [...this.contacts.items.values()].filter((c) => c.organizationId === organizationId);
  }

  private async stageIndex(organizationId: string) {
    const list = await this.stages.listByOrganization(organizationId);
    return new Map(list.map((s) => [s.id, s]));
  }

  private async matching(organizationId: string, filter: SegmentFilter) {
    const stageById = await this.stageIndex(organizationId);
    return this.orgContacts(organizationId).filter((c) => {
      const stageKind = c.stageId ? stageById.get(c.stageId)?.kind : undefined;
      const subject: SegmentSubject = {
        stageKind: (stageKind as PipelineStageKind | undefined) ?? null,
        tags: c.tags,
        segment: c.segment as SegmentSubject["segment"],
        ownerMembershipId: c.ownerMembershipId ?? null,
      };
      return matchesSegmentFilter(filter, subject);
    });
  }
}
