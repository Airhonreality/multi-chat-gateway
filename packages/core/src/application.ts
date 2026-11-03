import type {
  Conversation,
  Message,
  OutboxItem,
  InboundEvent,
  Contact,
  AiRun,
  AiDraft,
  CatalogItem,
  Project,
  PipelineStage,
  Secret,
} from "./domain";
import type { InboundEventV1, MessageStatus } from "@agency/contracts";

/* ------------------------------------------------------------------ */
/*  Repositorios (puertos de datos)                                   */
/* ------------------------------------------------------------------ */

export interface ConversationRepository {
  findById(id: string, organizationId: string): Promise<Conversation | null>;
  findByChannelIdentity(
    channelId: string,
    identityId: string,
  ): Promise<Conversation | null>;
  save(conversation: Conversation): Promise<void>;
  incrementSeqAndVersion(
    id: string,
    organizationId: string,
    expectedVersion: number | null,
    automode?: "AI_ON" | null,
  ): Promise<{ lastSeq: number; version: number } | null>;
}

export interface MessageRepository {
  findById(id: string, organizationId: string): Promise<Message | null>;
  findByConversation(conversationId: string, organizationId: string): Promise<Message[]>;
  save(message: Message): Promise<void>;
  updateStatus(
    id: string,
    organizationId: string,
    status: MessageStatus,
    providerMessageId?: string | null,
    error?: unknown | null,
  ): Promise<void>;
}

export interface OutboxRepository {
  claimPending(
    limit: number,
    claimedBy: string,
    ttlSeconds: number,
  ): Promise<OutboxItem[]>;
  markDone(id: string): Promise<void>;
  markRetry(id: string, nextAttemptAt: Date, error?: unknown | null): Promise<void>;
  markDead(id: string, error?: unknown | null): Promise<void>;
  insert(item: Omit<OutboxItem, "id" | "createdAt" | "updatedAt">): Promise<string>;
}

export interface InboundEventRepository {
  insertIdempotent(
    event: Omit<InboundEvent, "id" | "receivedAt" | "attempts" | "lastError">,
  ): Promise<{ inserted: boolean; id: string }>;
  markProcessed(id: string): Promise<void>;
  findUnprocessed(olderThanMinutes: number): Promise<InboundEvent[]>;
}

export interface ContactRepository {
  findById(id: string, organizationId: string): Promise<Contact | null>;
  upsert(contact: Contact): Promise<void>;
}

export interface AiRunRepository {
  create(run: Omit<AiRun, "id" | "createdAt">): Promise<string>;
  finish(
    id: string,
    patch: Partial<Pick<AiRun, "output" | "status" | "error" | "finishedAt" | "latencyMs" | "inputTokens" | "outputTokens" | "costMicroUsd">>,
  ): Promise<void>;
}

export interface AiDraftRepository {
  create(draft: Omit<AiDraft, "id" | "createdAt">): Promise<string>;
  updateStatus(id: string, status: string, decidedBy?: string | null): Promise<void>;
}

export interface CatalogRepository {
  search(
    organizationId: string,
    query: string,
    limit?: number,
  ): Promise<CatalogItem[]>;
  getById(id: string, organizationId: string): Promise<CatalogItem | null>;
  upsert(item: Omit<CatalogItem, "updatedAt">): Promise<void>;
}

export interface ProjectRepository {
  listByOrganization(organizationId: string): Promise<Project[]>;
  save(project: Project): Promise<void>;
}

export interface PipelineStageRepository {
  listByOrganization(organizationId: string): Promise<PipelineStage[]>;
}

export interface SecretRepository {
  getByName(organizationId: string, name: string): Promise<Secret | null>;
  save(secret: Omit<Secret, "id" | "createdAt">): Promise<string>;
}

/* ------------------------------------------------------------------ */
/*  Casos de uso                                                      */
/* ------------------------------------------------------------------ */

export interface IngestInboundInput {
  event: InboundEventV1;
  organizationId: string;
  channelId: string;
}

export interface IngestInboundOutput {
  conversationId: string;
  messageId: string;
  isDuplicate: boolean;
  routedToAi: boolean;
}

export interface DispatchMessageInput {
  conversationId: string;
  intent: { kind: "text"; text: string };
  actor: "human" | "ai";
  expectedVersion: number | null;
  actorMembershipId: string | null;
}

export interface DispatchMessageOutput {
  messageId: string;
  seq: number;
  version: number;
  canceled: boolean;
  reason: string | null;
}

export interface SetAutomodeInput {
  conversationId: string;
  organizationId: string;
  automode: "AI_ON" | "HUMAN";
  reason: string;
  actorMembershipId: string | null;
}

export interface ApplicationPorts {
  conversations: ConversationRepository;
  messages: MessageRepository;
  outbox: OutboxRepository;
  inboundEvents: InboundEventRepository;
  contacts: ContactRepository;
  aiRuns: AiRunRepository;
  aiDrafts: AiDraftRepository;
  catalog: CatalogRepository;
  projects: ProjectRepository;
  pipelineStages: PipelineStageRepository;
  secrets: SecretRepository;
}
