import type { OutboundMessageV1, MessageStatus, InboundEventV1 } from "@agency/contracts";
import type {
  AiDraft,
  AiDraftReads,
  AiDraftRepository,
  ApplicationPorts,
  CatalogItem,
  ChannelPort,
  Clock,
  Contact,
  Conversation,
  HistoryMessagePatch,
  HistoryMessageRepository,
  IdGenerator,
  InboundEvent,
  Message,
  OutboxItem,
  ClaimedOutboxItem,
  PendingReceipt,
  Quote,
  QuoteRepository,
  TxRepos,
} from "../src";
import { ganaNombre } from "../src";
import { marcaDeEventoGuardado, ultimoInstanteContable } from "../src/pipeline/orden-historial";
import { compararBandeja } from "../src/domain";

/** La mayor de dos horas, con null como ausencia (como greatest en SQL). */
function maxFecha(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

/** Mismo rango que la base y el mock (D69): una marca fuera de él no cuenta como hora del último mensaje. */
function enRangoMarca(fecha: Date | null | undefined): Date | null {
  if (!fecha) return null;
  const ms = fecha.getTime();
  return ms >= 1_000_000_000 * 1000 && ms < 4_102_444_800 * 1000 ? fecha : null;
}

/*
 * Dobles locales de los puertos para las pruebas de core. Core no puede importar
 * @agency/mock (regla de capas), así que la semántica que importa al caso de uso
 * (CAS de versión, idempotencia de ingesta, deduplicación del outbox) se repite aquí.
 */

export const ORG = "11111111-1111-4111-8111-111111111111";
export const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
export const CHANNEL = "33333333-3333-4333-8333-333333333333";
export const MEMBERSHIP = "44444444-4444-4444-8444-444444444444";
export const T0 = new Date("2024-06-01T10:00:00Z");

export class FixedClock implements Clock {
  constructor(private current: Date = T0) {}
  now(): Date {
    return new Date(this.current.getTime());
  }
  advanceHours(hours: number): void {
    this.current = new Date(this.current.getTime() + hours * 3_600_000);
  }
}

let counter = 0;
export class SequentialIds implements IdGenerator {
  next(): string {
    counter += 1;
    return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
  }
}

export function newConversation(over: Partial<Conversation> = {}): Conversation {
  return {
    id: "a0000000-0000-4000-8000-000000000001",
    organizationId: ORG,
    channelId: CHANNEL,
    contactId: "c0000000-0000-4000-8000-000000000001",
    identityId: "34600000001",
    automode: "AI_ON",
    automodeReason: null,
    version: 1,
    lastSeq: 2,
    lastMessageAt: T0,
    lastInboundAt: new Date(T0.getTime() - 2 * 3_600_000),
    assigneeMembershipId: null,
    status: "open",
    unreadCount: 0,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  };
}

export class FakeConversations {
  items = new Map<string, Conversation>();
  /** Proveedor por conversación para la ventana de 24 h (por defecto, null: canal sin proveedor conocido). */
  providers = new Map<string, string>();

  async channelProviderOf(id: string, organizationId: string): Promise<string | null> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return null;
    return this.providers.get(id) ?? null;
  }

  async listByOrganization(organizationId: string): Promise<Conversation[]> {
    return [...this.items.values()].filter((c) => c.organizationId === organizationId).map((c) => ({ ...c }));
  }

  /**
   * Bandeja: sin archivadas y en el orden de compararBandeja. Sin mensajes no puede ocultar los chats de solo avisos
   * (H1): esa regla se prueba contra la base (db).
   */
  async listBandeja(organizationId: string): Promise<Conversation[]> {
    return [...this.items.values()]
      .filter((c) => c.organizationId === organizationId && c.archived !== true)
      .sort(compararBandeja)
      .map((c) => ({ ...c }));
  }

  async listPinnedByChannel(organizationId: string, channelId: string): Promise<Conversation[]> {
    return [...this.items.values()]
      .filter((c) => c.organizationId === organizationId && c.channelId === channelId && c.pinnedAt != null)
      .map((c) => ({ ...c }));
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

  async findById(id: string, organizationId: string): Promise<Conversation | null> {
    const c = this.items.get(id);
    return c && c.organizationId === organizationId ? { ...c } : null;
  }
  async findByChannelIdentity(channelId: string, identityId: string): Promise<Conversation | null> {
    for (const c of this.items.values()) {
      if (c.channelId === channelId && c.identityId === identityId) return { ...c };
    }
    return null;
  }
  /**
   * Como el adaptador real (D97): crea la fila o, si ya existe, actualiza solo la hora del último mensaje (solo sube),
   * el nombre del chat (solo si gana la regla DP2) y updatedAt. El resto de campos de control no se toca.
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
    const guardado = c.chatDisplayName
      ? { texto: c.chatDisplayName, rango: c.chatDisplayNameRango ?? null, marca: c.chatDisplayNameMarca ?? null }
      : null;
    const gana = ganaNombre(candidato, guardado);
    this.items.set(conversation.id, {
      ...c,
      lastMessageAt: maxFecha(c.lastMessageAt, enRangoMarca(conversation.lastMessageAt)),
      ...(gana
        ? { chatDisplayName: candidato.texto, chatDisplayNameRango: candidato.rango, chatDisplayNameMarca: candidato.marca }
        : {}),
      updatedAt: conversation.updatedAt,
    });
  }
  /** Como el adaptador real: solo sube la hora y no toca el resto de la fila. */
  async avanzarUltimoMensaje(id: string, organizationId: string, instante: Date): Promise<void> {
    const c = this.items.get(id);
    const valida = enRangoMarca(instante);
    if (!c || c.organizationId !== organizationId || !valida) return;
    this.items.set(id, { ...c, lastMessageAt: maxFecha(c.lastMessageAt, valida) });
  }
  async registrarEntrante(id: string, organizationId: string, entrante: { occurredAt: Date; now: Date }): Promise<void> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return;
    this.items.set(id, {
      ...c,
      unreadCount: c.unreadCount + 1,
      lastInboundAt: maxFecha(c.lastInboundAt, entrante.occurredAt),
      lastMessageAt: maxFecha(c.lastMessageAt, enRangoMarca(entrante.occurredAt)),
      status: "open",
      updatedAt: entrante.now,
    });
  }
  async setLastSeqIfVersion(id: string, organizationId: string, expectedVersion: number, lastSeq: number): Promise<boolean> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId || c.version !== expectedVersion) return false;
    this.items.set(id, { ...c, lastSeq, updatedAt: new Date() });
    return true;
  }
  async setAssignee(id: string, organizationId: string, membershipId: string | null): Promise<void> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId) return;
    this.items.set(id, { ...c, assigneeMembershipId: membershipId, updatedAt: new Date() });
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
    const next = { ...c, version: c.version + 1, lastSeq: c.lastSeq + 1 };
    this.items.set(id, next);
    return { lastSeq: next.lastSeq, version: next.version };
  }
  async setAutomodeIfVersion(
    id: string,
    organizationId: string,
    expectedVersion: number,
    automode: "AI_ON" | "HUMAN",
    reason: string | null,
  ): Promise<{ version: number } | null> {
    const c = this.items.get(id);
    if (!c || c.organizationId !== organizationId || c.version !== expectedVersion) return null;
    const next = { ...c, automode, automodeReason: reason, version: c.version + 1 };
    this.items.set(id, next);
    return { version: next.version };
  }
}

export class FakeMessages {
  items = new Map<string, Message>();

  async findById(id: string, organizationId: string): Promise<Message | null> {
    const m = this.items.get(id);
    return m && m.organizationId === organizationId ? { ...m } : null;
  }
  async findByConversation(conversationId: string, organizationId: string): Promise<Message[]> {
    return [...this.items.values()]
      .filter((m) => m.conversationId === conversationId && m.organizationId === organizationId)
      .sort((a, b) => a.seq - b.seq);
  }
  /** Idempotente por (conversationId, clientRef), como el adaptador real. */
  async save(message: Message): Promise<void> {
    const dup = [...this.items.values()].some(
      (m) => m.conversationId === message.conversationId && m.clientRef === message.clientRef,
    );
    if (!dup) this.items.set(message.id, { ...message });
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
    this.items.set(id, {
      ...m,
      status,
      providerMessageId: providerMessageId === undefined ? m.providerMessageId : providerMessageId,
      error: error === undefined ? m.error : error,
    });
  }

  /** Recibos a la espera del id de proveedor (mismo contrato que MessageReceiptRepository). */
  pending: Array<{ organizationId: string; providerMessageId: string; receipt: PendingReceipt }> = [];

  async findByProviderMessageId(providerMessageId: string, organizationId: string): Promise<Message | null> {
    for (const m of this.items.values()) {
      if (m.providerMessageId === providerMessageId && m.organizationId === organizationId) return { ...m };
    }
    return null;
  }
  async applyReceipt(
    id: string,
    organizationId: string,
    patch: { status: MessageStatus; deliveredAt: Date | null; readAt: Date | null; error: unknown | null },
  ): Promise<void> {
    const m = this.items.get(id);
    if (m && m.organizationId === organizationId) this.items.set(id, { ...m, ...patch });
  }
  async lockProviderMessageId(): Promise<void> {}
  async recordPending(organizationId: string, providerMessageId: string, receipt: PendingReceipt): Promise<void> {
    const dup = this.pending.some(
      (p) => p.organizationId === organizationId && p.providerMessageId === providerMessageId && p.receipt.status === receipt.status,
    );
    if (!dup) this.pending.push({ organizationId, providerMessageId, receipt: { ...receipt } });
  }
  async takePending(organizationId: string, providerMessageId: string): Promise<PendingReceipt[]> {
    const taken = this.pending.filter((p) => p.organizationId === organizationId && p.providerMessageId === providerMessageId);
    this.pending = this.pending.filter((p) => !taken.includes(p));
    return taken.map((p) => ({ ...p.receipt })).sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  }
}

/** Operaciones de historial sobre el mismo mapa de mensajes que FakeMessages (mismo almacén). */
export class FakeHistoryMessages implements HistoryMessageRepository {
  /** Llamadas a la etapa (g), en orden. La base real recalcula la hora en la misma transacción. */
  readonly recalculos: Array<{ conversationId: string; organizationId: string }> = [];

  /** Con `conversations`, la etapa (g) fija la hora del último mensaje igual que la base (regla de ultimoInstanteContable). */
  constructor(
    private readonly messages: FakeMessages,
    private readonly conversations?: FakeConversations,
  ) {}

  async recalcularUltimoMensaje(conversationId: string, organizationId: string): Promise<void> {
    this.recalculos.push({ conversationId, organizationId });
    const c = this.conversations?.items.get(conversationId);
    if (!c || c.organizationId !== organizationId) return;
    const delChat = [...this.messages.items.values()].filter(
      (m) => m.conversationId === conversationId && m.organizationId === organizationId,
    );
    this.conversations!.items.set(conversationId, { ...c, lastMessageAt: ultimoInstanteContable(delChat) });
  }

  async findInOrganizationByProviderMessageId(organizationId: string, providerMessageId: string) {
    for (const m of this.messages.items.values()) {
      if (m.organizationId === organizationId && m.providerMessageId === providerMessageId) return { ...m };
    }
    return null;
  }
  async findByProviderMessageId(conversationId: string, organizationId: string, providerMessageId: string) {
    for (const m of this.messages.items.values()) {
      if (m.conversationId === conversationId && m.organizationId === organizationId && m.providerMessageId === providerMessageId) {
        return { ...m };
      }
    }
    return null;
  }
  async patch(id: string, organizationId: string, patch: HistoryMessagePatch): Promise<void> {
    const m = this.messages.items.get(id);
    if (m && m.organizationId === organizationId) this.messages.items.set(id, { ...m, ...patch });
  }
  async listFromInstant(conversationId: string, organizationId: string, instante: Date) {
    const cola = [];
    for (const m of this.messages.items.values()) {
      if (m.conversationId !== conversationId || m.organizationId !== organizationId) continue;
      const instanteOrden = (m.occurredAt ?? m.createdAt).getTime();
      if (instanteOrden >= instante.getTime()) {
        cola.push({ id: m.id, seq: m.seq, occurredAt: m.occurredAt ?? null, createdAt: m.createdAt, providerMessageId: m.providerMessageId });
      }
    }
    return cola;
  }
  async listOrderKeys(conversationId: string, organizationId: string) {
    const claves = [];
    for (const m of this.messages.items.values()) {
      if (m.conversationId === conversationId && m.organizationId === organizationId) {
        claves.push({
          id: m.id,
          seq: m.seq,
          occurredAt: m.occurredAt ?? null,
          createdAt: m.createdAt,
          providerMessageId: m.providerMessageId,
        });
      }
    }
    return claves.sort((a, b) => a.seq - b.seq);
  }
  async assignSeqs(
    conversationId: string,
    organizationId: string,
    assignments: Array<{ id: string; seq: number }>,
  ): Promise<void> {
    for (const a of assignments) {
      const m = this.messages.items.get(a.id);
      if (m && m.conversationId === conversationId && m.organizationId === organizationId) {
        this.messages.items.set(a.id, { ...m, seq: a.seq });
      }
    }
  }
  async fijarOccurredAt(
    conversationId: string,
    organizationId: string,
    asignaciones: ReadonlyArray<{ id: string; occurredAt: Date }>,
  ): Promise<void> {
    for (const a of asignaciones) {
      const m = this.messages.items.get(a.id);
      if (m && m.conversationId === conversationId && m.organizationId === organizationId) {
        this.messages.items.set(a.id, { ...m, occurredAt: a.occurredAt });
      }
    }
  }
}

export class FakeOutbox {
  items = new Map<string, OutboxItem>();
  private n = 0;

  /** El reloj inyectado decide qué elementos están vencidos (backoff simulable). */
  constructor(private readonly now: () => Date = () => new Date()) {}

  async claimPending(limit: number, claimedBy: string, ttlSeconds: number): Promise<ClaimedOutboxItem[]> {
    const now = this.now();
    // Igual que el repositorio real: pendientes/reintentos vencidos y leases de claimed ya vencidos.
    const due = [...this.items.values()]
      .filter(
        (i) =>
          ((i.status === "pending" || i.status === "retry") && i.nextAttemptAt <= now) ||
          (i.status === "claimed" && i.claimedUntil !== null && i.claimedUntil <= now),
      )
      .slice(0, limit);
    return due.map((i) => {
      const claimed = {
        ...i,
        status: "claimed" as const,
        claimedBy,
        claimedUntil: new Date(now.getTime() + ttlSeconds * 1000),
      };
      this.items.set(i.id, claimed);
      return { ...claimed, leaseRecovered: i.status === "claimed" };
    });
  }
  async markDone(id: string): Promise<void> {
    this.patch(id, { status: "done" });
  }
  async markRetry(id: string, nextAttemptAt: Date, error?: unknown | null): Promise<void> {
    const item = this.items.get(id);
    this.patch(id, {
      status: "retry",
      nextAttemptAt,
      lastError: error ?? null,
      attempts: (item?.attempts ?? 0) + 1,
      claimedBy: null,
      claimedUntil: null,
    });
  }
  async markDead(id: string, error?: unknown | null): Promise<void> {
    this.patch(id, { status: "dead", lastError: error ?? null });
  }
  /** Idempotente por (kind, dedupeKey). */
  async insert(item: Omit<OutboxItem, "id" | "createdAt" | "updatedAt">): Promise<string> {
    for (const existing of this.items.values()) {
      if (existing.kind === item.kind && existing.dedupeKey === item.dedupeKey) return existing.id;
    }
    this.n += 1;
    const id = `f0000000-0000-4000-8000-${String(this.n).padStart(12, "0")}`;
    const now = new Date();
    this.items.set(id, { ...item, id, createdAt: now, updatedAt: now });
    return id;
  }
  private patch(id: string, patch: Partial<OutboxItem>): void {
    const item = this.items.get(id);
    if (item) this.items.set(id, { ...item, ...patch, updatedAt: new Date() });
  }
}

export class FakeInboundEvents {
  items = new Map<string, InboundEvent>();
  private byKey = new Map<string, string>();
  private n = 0;

  async insertIdempotent(event: Omit<InboundEvent, "id" | "receivedAt" | "attempts" | "lastError">) {
    const key = `${event.channelId}:${event.providerEventId}`;
    const existing = this.byKey.get(key);
    if (existing) return { inserted: false, id: existing };
    this.n += 1;
    const id = `e0000000-0000-4000-8000-${String(this.n).padStart(12, "0")}`;
    this.items.set(id, { ...event, id, receivedAt: new Date(), attempts: 0, lastError: null });
    this.byKey.set(key, id);
    return { inserted: true, id };
  }
  async markProcessed(id: string): Promise<void> {
    const e = this.items.get(id);
    if (e) this.items.set(id, { ...e, processedAt: new Date() });
  }
  async findUnprocessed(): Promise<InboundEvent[]> {
    return [...this.items.values()].filter((e) => e.processedAt === null);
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

export class FakeContacts {
  items = new Map<string, Contact>();
  async findById(id: string, organizationId: string): Promise<Contact | null> {
    const c = this.items.get(id);
    return c && c.organizationId === organizationId ? { ...c } : null;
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

export class FakeAiDrafts implements AiDraftRepository, AiDraftReads {
  items = new Map<string, AiDraft>();
  async create(draft: Omit<AiDraft, "id" | "createdAt">): Promise<string> {
    const id = new SequentialIds().next();
    this.items.set(id, { ...draft, id, createdAt: T0 });
    return id;
  }
  async updateStatus(id: string, status: string, decidedBy?: string | null): Promise<void> {
    const d = this.items.get(id);
    if (d) this.items.set(id, { ...d, status, decidedByMembershipId: decidedBy ?? null, decidedAt: T0 });
  }
  async findById(id: string, organizationId: string): Promise<AiDraft | null> {
    const d = this.items.get(id);
    return d && d.organizationId === organizationId ? { ...d } : null;
  }
}

export class FakeCatalog {
  items = new Map<string, CatalogItem>();
  async search(): Promise<CatalogItem[]> {
    return [...this.items.values()];
  }
  async getById(id: string, organizationId: string): Promise<CatalogItem | null> {
    const i = this.items.get(id);
    return i && i.organizationId === organizationId ? { ...i } : null;
  }
  async upsert(item: Omit<CatalogItem, "updatedAt">): Promise<void> {
    this.items.set(item.id, { ...item, updatedAt: T0 });
  }
}

export class FakeQuotes implements QuoteRepository {
  items = new Map<string, Quote>();
  async save(quote: Quote): Promise<void> {
    this.items.set(quote.id, { ...quote });
  }
  async findById(id: string, organizationId: string): Promise<Quote | null> {
    const q = this.items.get(id);
    return q && q.organizationId === organizationId ? { ...q } : null;
  }
}

/** Canal de prueba: éxito por defecto; `script` fija el resultado de cada envío en orden. */
export class ScriptedChannel implements Pick<ChannelPort, "send"> {
  sent: OutboundMessageV1[] = [];
  script: Array<"ok" | "unknown" | "transient" | "permanent"> = [];

  async send(msg: OutboundMessageV1) {
    this.sent.push(msg);
    const next = this.script.shift() ?? "ok";
    if (next === "transient") {
      return { ok: false as const, error: { code: "TRANSIENT", message: "transitorio", retryable: true } };
    }
    if (next === "permanent") {
      return { ok: false as const, error: { code: "PERMANENT", message: "permanente", retryable: false } };
    }
    return { ok: true as const, value: { providerMessageId: next === "unknown" ? null : `p-${this.sent.length}` } };
  }
}

export function inboundEvent(over: Partial<InboundEventV1> = {}): InboundEventV1 {
  return {
    schemaVersion: 1,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "cloud-api",
    providerEventId: "wamid.HBgL001",
    providerMessageId: "wamid.HBgL001",
    externalContactId: "34600000001",
    contactDisplayName: "Lucía Martínez",
    occurredAt: T0.toISOString(),
    direction: "inbound",
    content: { type: "text", text: "Hola, ¿cuánto cuesta una mesa?" },
    ...over,
  } as InboundEventV1;
}

/**
 * Unidad de trabajo sin transacciones (como en mock): `run` pasa los mismos repositorios.
 * Se pasa el objeto de puertos completo; si una prueba sustituye un repositorio, debe volver a
 * llamar a `withUow` con el objeto resultante.
 */
export function withUow<T extends object>(ports: T): T & { uow: { run: <R>(fn: (repos: TxRepos) => Promise<R>) => Promise<R> } } {
  const uow = {
    run: <R>(fn: (repos: TxRepos) => Promise<R>) =>
      fn({ ...ports, receipts: (ports as unknown as { messages: unknown }).messages } as unknown as TxRepos),
  };
  return { ...ports, uow };
}

export function emptyPorts() {
  const conversations = new FakeConversations();
  const messages = new FakeMessages();
  const outbox = new FakeOutbox();
  const inboundEvents = new FakeInboundEvents();
  const contacts = new FakeContacts();
  const aiDrafts = new FakeAiDrafts();
  const catalog = new FakeCatalog();
  const quotes = new FakeQuotes();
  const historyMessages = new FakeHistoryMessages(messages, conversations);
  return withUow({ conversations, messages, outbox, inboundEvents, contacts, aiDrafts, catalog, quotes, historyMessages });
}

export type FakePorts = ReturnType<typeof emptyPorts>;
export type { ApplicationPorts };
