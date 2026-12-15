import { z } from "zod";
import {
  ok,
  err,
  type AiBudgetPort,
  type AiPipelineConfig,
  type AiPipelinePorts,
  type AiRun,
  type AiRunRepository,
  type CatalogItem,
  type CatalogRepository,
  type Contact,
  type Conversation,
  type DocumentChunk,
  type DocumentSearchPort,
  type FlujosPort,
  type LLMPort,
  type Message,
  type Project,
  type ProjectRepository,
  type Result,
  type TimerPort,
} from "../../src";
import type { PricingByRole } from "../../src";
import {
  FakeAiDrafts,
  FakeContacts,
  FakeConversations,
  FakeMessages,
  FakeOutbox,
  FixedClock,
  ORG,
  SequentialIds,
  T0,
  newConversation,
} from "../fakes";

export const CONV_ID = "a0000000-0000-4000-8000-000000000001";
export const CONTACT_ID = "c0000000-0000-4000-8000-000000000001";
export const PROJECT_ID = "90000000-0001-4000-8000-000000000001";

export const PRICING: PricingByRole = {
  analyzer: { inputPerMTokMicroUsd: 1_000_000, outputPerMTokMicroUsd: 4_000_000 },
  generator: { inputPerMTokMicroUsd: 3_000_000, outputPerMTokMicroUsd: 15_000_000 },
  validator: { inputPerMTokMicroUsd: 1_000_000, outputPerMTokMicroUsd: 4_000_000 },
};

export function baseConfig(over: Partial<AiPipelineConfig> = {}): AiPipelineConfig {
  return {
    persona: { defaultMode: "auto_send", actionModes: {}, prohibitedTerms: ["garantía total"] },
    language: "es",
    channelMaxTextLength: 1000,
    maxContextTokens: 1500,
    maxContextMessages: 30,
    dailyLimitMicroUsd: 1_000_000_000n,
    pricing: PRICING,
    timeoutMs: 5_000,
    totalTimeoutMs: 20_000,
    maxRewrites: 1,
    staleAfterDays: 30,
    ...over,
  };
}

/** Respuesta del modelo. Un objeto `{ __fail: code }` simula un error del proveedor. */
export type Responder = (
  role: string,
  messages: Array<{ role: string; content: string }>,
  tools: string[],
) => unknown | Promise<unknown>;

export interface LlmCall {
  role: string;
  messages: Array<{ role: string; content: string }>;
  tools: string[];
}

/** LLM de guion: cada llamada la responde `responder`; la salida se valida con el esquema. */
export class ScriptedLLM implements LLMPort {
  calls: LlmCall[] = [];
  constructor(private responder: Responder) {}

  async generateStructured<T>(args: {
    role: string;
    schema: z.ZodType<T>;
    messages: Array<{ role: string; content: string }>;
    tools?: Array<{ name: string; parameters: z.ZodType }>;
  }): Promise<Result<T, { code: string; message: string }>> {
    const tools = args.tools?.map((t) => t.name) ?? [];
    this.calls.push({ role: args.role, messages: args.messages.map((m) => ({ ...m })), tools });
    const value = await this.responder(args.role, args.messages, tools);
    if (typeof value === "object" && value !== null && "__fail" in value) {
      return err({ code: String((value as { __fail: unknown }).__fail), message: "fallo simulado" });
    }
    const parsed = args.schema.safeParse(value);
    if (!parsed.success) return err({ code: "LLM_SCHEMA", message: "Salida no válida" });
    return ok(parsed.data as T);
  }

  callsFor(role: string): LlmCall[] {
    return this.calls.filter((c) => c.role === role);
  }
}

/** Temporizador controlable: los plazos vencen solo cuando el test avanza el reloj. */
export class ManualTimers implements TimerPort {
  now = 0;
  private pending: Array<{ due: number; resolve: () => void }> = [];

  start(ms: number): { elapsed: Promise<void>; cancel(): void } {
    const entry = { due: this.now + ms, resolve: () => undefined as () => void };
    const elapsed = new Promise<void>((resolve) => {
      entry.resolve = resolve;
    });
    this.pending.push(entry);
    return {
      elapsed,
      cancel: () => {
        this.pending = this.pending.filter((p) => p !== entry);
      },
    };
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  advance(ms: number): void {
    this.now += ms;
    for (const p of [...this.pending]) {
      if (p.due <= this.now) {
        this.pending = this.pending.filter((x) => x !== p);
        p.resolve();
      }
    }
  }

  /** Espera a que haya al menos `n` temporizadores activos (el pipeline los crea tras sus lecturas). */
  async waitForTimers(n = 1): Promise<void> {
    for (let i = 0; i < 1000 && this.pending.length < n; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
}

export class CatalogFake implements CatalogRepository {
  items = new Map<string, CatalogItem>();
  lastSearchOrg: string | null = null;

  async search(organizationId: string, query: string, limit = 10): Promise<CatalogItem[]> {
    this.lastSearchOrg = organizationId;
    const q = query.toLowerCase();
    return [...this.items.values()]
      .filter((i) => i.organizationId === organizationId && (i.name.toLowerCase().includes(q) || i.category?.toLowerCase().includes(q) || i.sku?.toLowerCase().includes(q)))
      .slice(0, limit);
  }
  async getById(id: string, organizationId: string): Promise<CatalogItem | null> {
    const i = this.items.get(id);
    return i && i.organizationId === organizationId ? { ...i } : null;
  }
  async upsert(item: Omit<CatalogItem, "updatedAt">): Promise<void> {
    this.items.set(item.id, { ...item, updatedAt: T0 });
  }
}

export function catalogItem(over: Partial<CatalogItem> & { id: string }): CatalogItem {
  return {
    organizationId: ORG,
    dataSourceId: null,
    externalId: `EXT-${over.id.slice(-4)}`,
    sku: "SKU-0001",
    name: "Mesa roble",
    description: null,
    category: "Muebles",
    unit: "pieza",
    priceMinor: 120_000n,
    currency: "EUR",
    attributes: {},
    status: "active",
    sourceUpdatedAt: T0,
    contentHash: "h",
    updatedAt: T0,
    ...over,
  };
}

export class ProjectsFake implements ProjectRepository {
  items: Project[] = [];
  async listByOrganization(organizationId: string): Promise<Project[]> {
    return this.items.filter((p) => p.organizationId === organizationId);
  }
  async save(project: Project): Promise<void> {
    this.items.push(project);
  }
}

export class AiRunsFake implements AiRunRepository {
  runs = new Map<string, AiRun & { finished?: Record<string, unknown> }>();
  private n = 0;
  async create(run: Omit<AiRun, "id" | "createdAt">): Promise<string> {
    this.n += 1;
    const id = `b0000000-0000-4000-8000-${String(this.n).padStart(12, "0")}`;
    this.runs.set(id, { ...run, id, createdAt: T0 });
    return id;
  }
  async finish(id: string, patch: Record<string, unknown>): Promise<void> {
    const r = this.runs.get(id);
    if (r) this.runs.set(id, { ...r, ...(patch as Partial<AiRun>), finished: patch });
  }
}

export class BudgetFake implements AiBudgetPort {
  spent = new Map<string, bigint>();
  async spentOn(organizationId: string, day: string): Promise<bigint> {
    return this.spent.get(`${organizationId}|${day}`) ?? 0n;
  }
  async record(organizationId: string, day: string, costMicroUsd: bigint): Promise<void> {
    const key = `${organizationId}|${day}`;
    this.spent.set(key, (this.spent.get(key) ?? 0n) + costMicroUsd);
  }
}

export class DocsFake implements DocumentSearchPort {
  chunks: DocumentChunk[] = [];
  async search(_org: string, _query: string, limit: number): Promise<DocumentChunk[]> {
    return this.chunks.slice(0, limit);
  }
}

export interface WorldOptions {
  customerText?: string;
  conversation?: Partial<Conversation>;
  contact?: Partial<Contact> | null;
  notesPinned?: string | null;
  catalog?: CatalogItem[];
  projects?: Project[];
  llm: LLMPort;
  judge?: LLMPort;
  timers?: TimerPort;
  now?: Date;
  /** Selector del flujo activo. Sin él, el turno usa E9 (como en producción sin flujo activo). */
  flujos?: FlujosPort;
}

export interface World {
  ports: AiPipelinePorts;
  conversations: FakeConversations;
  messages: FakeMessages;
  outbox: FakeOutbox;
  drafts: FakeAiDrafts;
  runs: AiRunsFake;
  catalog: CatalogFake;
  projects: ProjectsFake;
  docs: DocsFake;
  budget: BudgetFake;
  contacts: FakeContacts;
  clock: FixedClock;
}

/** Mundo en memoria: una conversación AI_ON con un mensaje del cliente como último inbound. */
export function buildWorld(opts: WorldOptions): World {
  const clock = new FixedClock(opts.now ?? T0);
  const conversations = new FakeConversations();
  const messages = new FakeMessages();
  const outbox = new FakeOutbox();
  const drafts = new FakeAiDrafts();
  const runs = new AiRunsFake();
  const catalog = new CatalogFake();
  const projects = new ProjectsFake();
  const docs = new DocsFake();
  const budget = new BudgetFake();
  const contacts = new FakeContacts();

  const conv = newConversation({
    id: CONV_ID,
    contactId: CONTACT_ID,
    lastInboundAt: new Date(T0.getTime() - 60 * 60 * 1000),
    lastMessageAt: T0,
    ...opts.conversation,
  });
  conversations.items.set(conv.id, conv);
  void messages.save(msg(1, "outbound", "Buenas tardes", conv.id));
  void messages.save(msg(2, "inbound", opts.customerText ?? "Hola, buenas", conv.id));

  if (opts.contact !== null) {
    contacts.items.set(CONTACT_ID, {
      id: CONTACT_ID,
      organizationId: ORG,
      displayName: "Ana Lopez",
      phoneE164: "+34600123456",
      email: null,
      tags: [],
      stageId: null,
      projectId: PROJECT_ID,
      segment: "lead",
      notesPinned: opts.notesPinned ?? null,
      createdAt: T0,
      updatedAt: T0,
      ...opts.contact,
    });
  }
  for (const item of opts.catalog ?? []) catalog.items.set(item.id, item);
  projects.items = opts.projects ?? [
    {
      id: PROJECT_ID,
      organizationId: ORG,
      name: "Cocina roble",
      kind: "carpinteria",
      status: "active",
      metadata: {},
      createdAt: T0,
      updatedAt: T0,
    },
  ];

  const base = {
    conversations,
    messages,
    contacts,
    projects,
    catalog,
    outbox,
    aiRuns: runs,
    aiDrafts: drafts,
    documents: docs,
    budget,
    llm: opts.llm,
    judge: opts.judge,
    clock,
    ids: new SequentialIds(),
    timers: opts.timers,
    flujos: opts.flujos,
  };
  // Unidad de trabajo sin transacciones (mismos repositorios), como en el contenedor mock.
  const ports: AiPipelinePorts = {
    ...base,
    uow: {
      run: (fn) => fn({ conversations, messages, receipts: messages, outbox, inboundEvents: undefined, contacts, catalog, quotes: undefined, aiDrafts: drafts } as never),
    },
  };
  return { ports, conversations, messages, outbox, drafts, runs, catalog, projects, docs, budget, contacts, clock };
}

function msg(seq: number, direction: "inbound" | "outbound", text: string, conversationId: string): Message {
  return {
    id: `f0000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    organizationId: ORG,
    conversationId,
    seq,
    direction,
    authorType: direction === "inbound" ? "contact" : "human",
    authorMembershipId: null,
    aiRunId: null,
    contentType: "text",
    body: text,
    content: { type: "text", text },
    status: direction === "inbound" ? "received" : "sent",
    providerMessageId: null,
    clientRef: `ref-${seq}`,
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    createdAt: T0,
  };
}
