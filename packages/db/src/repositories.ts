import { eq, and, sql, ilike, or, asc } from "drizzle-orm";
import {
  ConversationRepository,
  MessageRepository,
  OutboxRepository,
  InboundEventRepository,
  ContactRepository,
  AiRunRepository,
  AiDraftRepository,
  CatalogRepository,
  ProjectRepository,
  PipelineStageRepository,
  SecretRepository,
} from "@agency/core";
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
} from "@agency/core";
import type { MessageStatus } from "@agency/contracts";
import { getDb } from "./connection";
import * as schema from "./schema";

// ---
// ---
// ---

export class DrizzleConversationRepository implements ConversationRepository {
  async findById(id: string, organizationId: string): Promise<Conversation | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(schema.conversations)
      .where(and(eq(schema.conversations.id, id), eq(schema.conversations.organizationId, organizationId)));
    return row ? this.mapConversation(row) : null;
  }

  async findByChannelIdentity(
    channelId: string,
    identityId: string,
  ): Promise<Conversation | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(schema.conversations)
      .where(and(eq(schema.conversations.channelId, channelId), eq(schema.conversations.identityId, identityId)));
    return row ? this.mapConversation(row) : null;
  }

  async save(conversation: Conversation): Promise<void> {
    const db = getDb();
    await db.insert(schema.conversations).values({
      id: conversation.id,
      organizationId: conversation.organizationId,
      channelId: conversation.channelId,
      contactId: conversation.contactId,
      identityId: conversation.identityId,
      automode: conversation.automode,
      automodeReason: conversation.automodeReason,
      version: conversation.version,
      lastSeq: conversation.lastSeq,
      lastMessageAt: conversation.lastMessageAt,
      lastInboundAt: conversation.lastInboundAt,
      assigneeMembershipId: conversation.assigneeMembershipId,
      status: conversation.status,
      unreadCount: conversation.unreadCount,
    }).onConflictDoUpdate({
      target: schema.conversations.id,
      set: {
        automode: conversation.automode,
        automodeReason: conversation.automodeReason,
        version: conversation.version,
        lastSeq: conversation.lastSeq,
        lastMessageAt: conversation.lastMessageAt,
        lastInboundAt: conversation.lastInboundAt,
        assigneeMembershipId: conversation.assigneeMembershipId,
        status: conversation.status,
        unreadCount: conversation.unreadCount,
        updatedAt: new Date(),
      },
    });
  }

  async incrementSeqAndVersion(
    id: string,
    organizationId: string,
    expectedVersion: number | null,
    automode?: "AI_ON" | null,
  ): Promise<{ lastSeq: number; version: number } | null> {
    const db = getDb();
    const conditions = [eq(schema.conversations.id, id), eq(schema.conversations.organizationId, organizationId)];
    if (expectedVersion !== null) {
      conditions.push(eq(schema.conversations.version, expectedVersion));
    }
    if (automode === "AI_ON") {
      conditions.push(eq(schema.conversations.automode, "AI_ON"));
    }

    const [row] = await db
      .update(schema.conversations)
      .set({
        version: sql`${schema.conversations.version} + 1`,
        lastSeq: sql`${schema.conversations.lastSeq} + 1`,
        updatedAt: new Date(),
      })
      .where(and(...conditions))
      .returning({ lastSeq: schema.conversations.lastSeq, version: schema.conversations.version });

    return row ? { lastSeq: Number(row.lastSeq), version: Number(row.version) } : null;
  }

  private mapConversation(row: any): Conversation {
    return {
      id: row.id,
      organizationId: row.organizationId,
      channelId: row.channelId,
      contactId: row.contactId,
      identityId: row.identityId,
      automode: row.automode,
      automodeReason: row.automodeReason,
      version: Number(row.version),
      lastSeq: Number(row.lastSeq),
      lastMessageAt: row.lastMessageAt ? new Date(row.lastMessageAt) : null,
      lastInboundAt: row.lastInboundAt ? new Date(row.lastInboundAt) : null,
      assigneeMembershipId: row.assigneeMembershipId,
      status: row.status,
      unreadCount: row.unreadCount,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }
}

// ---
// ---
// ---

export class DrizzleMessageRepository implements MessageRepository {
  async findById(id: string, organizationId: string): Promise<Message | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.id, id), eq(schema.messages.organizationId, organizationId)));
    return row ? this.mapMessage(row) : null;
  }

  async findByConversation(
    conversationId: string,
    organizationId: string,
  ): Promise<Message[]> {
    const db = getDb();
    const rows = await db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.organizationId, organizationId)))
      .orderBy(asc(schema.messages.seq));
    return rows.map((r: any) => this.mapMessage(r));
  }

  async save(message: Message): Promise<void> {
    const db = getDb();
    await db.insert(schema.messages).values({
      ...message,
      contentType: message.contentType as any,
    } as any).onConflictDoUpdate({
      target: [schema.messages.conversationId, schema.messages.clientRef],
      set: {
        status: message.status,
        providerMessageId: message.providerMessageId,
        error: message.error,
        sentAt: message.sentAt,
        deliveredAt: message.deliveredAt,
        readAt: message.readAt,
        updatedAt: new Date(),
      } as any,
    });
  }

  async updateStatus(
    id: string,
    organizationId: string,
    status: MessageStatus,
    providerMessageId?: string | null,
    error?: unknown | null,
  ): Promise<void> {
    const db = getDb();
    await db.update(schema.messages)
      .set({ status: status as any, providerMessageId, error } as any)
      .where(and(eq(schema.messages.id, id), eq(schema.messages.organizationId, organizationId)));
  }

  private mapMessage(row: any): Message {
    return {
      id: row.id,
      organizationId: row.organizationId,
      conversationId: row.conversationId,
      seq: Number(row.seq),
      direction: row.direction,
      authorType: row.authorType,
      authorMembershipId: row.authorMembershipId,
      aiRunId: row.aiRunId,
      contentType: row.contentType,
      body: row.body,
      content: row.content,
      status: row.status,
      providerMessageId: row.providerMessageId,
      clientRef: row.clientRef,
      error: row.error,
      sentAt: row.sentAt ? new Date(row.sentAt) : null,
      deliveredAt: row.deliveredAt ? new Date(row.deliveredAt) : null,
      readAt: row.readAt ? new Date(row.readAt) : null,
      createdAt: new Date(row.createdAt),
    };
  }
}

// ---
// ---
// ---

export class DrizzleOutboxRepository implements OutboxRepository {
  async claimPending(
    limit: number,
    claimedBy: string,
    ttlSeconds: number,
  ): Promise<OutboxItem[]> {
    const db = getDb();
    const now = new Date();
    const claimedUntil = new Date(now.getTime() + ttlSeconds * 1000);

    const rows = await db
      .update(schema.outbox)
      .set({
        status: "claimed",
        claimedBy,
        claimedUntil,
      })
      .where(
        and(
          or(
            eq(schema.outbox.status, "pending"),
            eq(schema.outbox.status, "retry"),
          ),
          sql`${schema.outbox.nextAttemptAt} <= ${now}`,
        ),
      )
      .returning();

    rows.sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime());
    return rows.slice(0, limit).map((r: any) => this.mapOutboxItem(r));
  }

  async markDone(id: string): Promise<void> {
    const db = getDb();
    await db.update(schema.outbox)
      .set({ status: "done", updatedAt: new Date() })
      .where(eq(schema.outbox.id, id));
  }

  async markRetry(
    id: string,
    nextAttemptAt: Date,
    error?: unknown | null,
  ): Promise<void> {
    const db = getDb();
    await db.update(schema.outbox)
      .set({
        status: "retry",
        nextAttemptAt,
        attempts: sql`${schema.outbox.attempts} + 1`,
        lastError: error ?? null,
        claimedBy: null,
        claimedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.outbox.id, id));
  }

  async markDead(id: string, error?: unknown | null): Promise<void> {
    const db = getDb();
    await db.update(schema.outbox)
      .set({
        status: "dead",
        lastError: error ?? null,
        claimedBy: null,
        claimedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.outbox.id, id));
  }

  async insert(
    item: Omit<OutboxItem, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    const db = getDb();
    const [row] = await db.insert(schema.outbox).values({
      ...item,
      claimedBy: null,
      claimedUntil: null,
      lastError: null,
    }).returning({ id: schema.outbox.id });
    if (!row) throw new Error("Failed to insert outbox item");
    return row.id;
  }

  private mapOutboxItem(row: any): OutboxItem {
    return {
      id: row.id,
      organizationId: row.organizationId,
      aggregateType: row.aggregateType,
      aggregateId: row.aggregateId,
      kind: row.kind,
      payload: row.payload,
      dedupeKey: row.dedupeKey,
      status: row.status,
      attempts: row.attempts,
      nextAttemptAt: new Date(row.nextAttemptAt),
      claimedBy: row.claimedBy,
      claimedUntil: row.claimedUntil ? new Date(row.claimedUntil) : null,
      lastError: row.lastError,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }
}

// ---
// ---
// ---

export class DrizzleInboundEventRepository implements InboundEventRepository {
  async insertIdempotent(
    event: Omit<InboundEvent, "id" | "receivedAt" | "attempts" | "lastError">,
  ): Promise<{ inserted: boolean; id: string }> {
    const db = getDb();
    const [existing] = await db
      .select({ id: schema.inboundEvents.id })
      .from(schema.inboundEvents)
      .where(and(
        eq(schema.inboundEvents.channelId, event.channelId),
        eq(schema.inboundEvents.providerEventId, event.providerEventId),
      ));

    if (existing) {
      return { inserted: false, id: existing.id };
    }

    const [row] = await db.insert(schema.inboundEvents).values({
      ...event,
      receivedAt: new Date(),
      processedAt: null,
      attempts: 0,
      lastError: null,
    }).returning({ id: schema.inboundEvents.id });

    if (!row) throw new Error("Failed to insert inbound event");
    return { inserted: true, id: row.id };
  }

  async markProcessed(id: string): Promise<void> {
    const db = getDb();
    await db.update(schema.inboundEvents)
      .set({ processedAt: new Date() })
      .where(eq(schema.inboundEvents.id, id));
  }

  async findUnprocessed(olderThanMinutes: number): Promise<InboundEvent[]> {
    const db = getDb();
    const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);
    const rows = await db
      .select()
      .from(schema.inboundEvents)
      .where(and(
        sql`${schema.inboundEvents.processedAt} IS NULL`,
        sql`${schema.inboundEvents.receivedAt} < ${cutoff}`,
      ));
    return rows.map((r: any) => this.mapInboundEvent(r));
  }

  private mapInboundEvent(row: any): InboundEvent {
    return {
      id: row.id,
      organizationId: row.organizationId,
      channelId: row.channelId,
      providerEventId: row.providerEventId,
      payloadRaw: row.payloadRaw,
      signatureVerified: row.signatureVerified,
      receivedAt: new Date(row.receivedAt),
      processedAt: row.processedAt ? new Date(row.processedAt) : null,
      attempts: row.attempts,
      lastError: row.lastError,
    };
  }
}

// ---
// ---
// ---

export class DrizzleContactRepository implements ContactRepository {
  async findById(id: string, organizationId: string): Promise<Contact | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(schema.contacts)
      .where(and(eq(schema.contacts.id, id), eq(schema.contacts.organizationId, organizationId)));
    return row ? this.mapContact(row) : null;
  }

  async upsert(contact: Contact): Promise<void> {
    const db = getDb();
    await db.insert(schema.contacts).values({
      id: contact.id,
      organizationId: contact.organizationId,
      displayName: contact.displayName,
      phoneE164: contact.phoneE164,
      email: contact.email,
      tags: contact.tags,
      stageId: contact.stageId,
      projectId: contact.projectId,
      segment: contact.segment as any,
      notesPinned: contact.notesPinned,
    }).onConflictDoUpdate({
      target: schema.contacts.id,
      set: {
        displayName: contact.displayName,
        phoneE164: contact.phoneE164,
        email: contact.email,
        tags: contact.tags,
        stageId: contact.stageId,
        projectId: contact.projectId,
        segment: contact.segment as any,
        notesPinned: contact.notesPinned,
        updatedAt: new Date(),
      },
    });
  }

  private mapContact(row: any): Contact {
    return {
      id: row.id,
      organizationId: row.organizationId,
      displayName: row.displayName,
      phoneE164: row.phoneE164,
      email: row.email,
      tags: row.tags || [],
      stageId: row.stageId,
      projectId: row.projectId,
      segment: row.segment,
      notesPinned: row.notesPinned,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }
}

// ---
// ---
// ---

export class DrizzleAiRunRepository implements AiRunRepository {
  async create(run: Omit<AiRun, "id" | "createdAt">): Promise<string> {
    const db = getDb();
    const [row] = await db.insert(schema.aiRuns).values({
      ...run,
      costMicroUsd: run.costMicroUsd ? Number(run.costMicroUsd) : null,
    } as any).returning({ id: schema.aiRuns.id });
    if (!row) throw new Error("Failed to insert ai run");
    return row.id;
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
    const db = getDb();
    await db.update(schema.aiRuns)
      .set({
        ...patch,
        finishedAt: patch.status ? new Date() : undefined,
      } as any)
      .where(eq(schema.aiRuns.id, id));
  }
}

// ---
// ---
// ---

export class DrizzleAiDraftRepository implements AiDraftRepository {
  async create(draft: Omit<AiDraft, "id" | "createdAt">): Promise<string> {
    const db = getDb();
    const [row] = await db.insert(schema.aiDrafts).values({
      ...draft,
      status: draft.status as any,
    } as any).returning({ id: schema.aiDrafts.id });
    if (!row) throw new Error("Failed to insert ai draft");
    return row.id;
  }

  async updateStatus(
    id: string,
    status: string,
    decidedBy?: string | null,
  ): Promise<void> {
    const db = getDb();
    await db.update(schema.aiDrafts)
      .set({
        status: status as any,
        decidedByMembershipId: decidedBy ?? null,
        decidedAt: decidedBy ? new Date() : null,
      })
      .where(eq(schema.aiDrafts.id, id));
  }
}

// ---
// ---
// ---

export class DrizzleCatalogRepository implements CatalogRepository {
  async search(
    organizationId: string,
    query: string,
    limit: number = 10,
  ): Promise<CatalogItem[]> {
    const db = getDb();
    const q = `%${query}%`;
    const rows = await db
      .select()
      .from(schema.catalogItems)
      .where(and(
        eq(schema.catalogItems.organizationId, organizationId),
        or(
          ilike(schema.catalogItems.name, q),
          ilike(schema.catalogItems.sku, q),
          ilike(schema.catalogItems.category, q),
        ),
      ))
      .limit(limit);
    return rows.map((r: any) => this.mapCatalogItem(r));
  }

  async getById(id: string, organizationId: string): Promise<CatalogItem | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(schema.catalogItems)
      .where(and(eq(schema.catalogItems.id, id), eq(schema.catalogItems.organizationId, organizationId)));
    return row ? this.mapCatalogItem(row) : null;
  }

  async upsert(item: Omit<CatalogItem, "updatedAt">): Promise<void> {
    const db = getDb();
    await db.insert(schema.catalogItems).values({
      ...item,
      updatedAt: new Date(),
      status: item.status as any,
      priceMinor: item.priceMinor ? Number(item.priceMinor) : null,
    } as any).onConflictDoUpdate({
      target: [schema.catalogItems.dataSourceId, schema.catalogItems.externalId],
      set: {
        name: item.name,
        description: item.description,
        category: item.category,
        unit: item.unit,
        priceMinor: item.priceMinor ? Number(item.priceMinor) : null,
        currency: item.currency,
        attributes: item.attributes,
        status: item.status as any,
        sourceUpdatedAt: item.sourceUpdatedAt,
        contentHash: item.contentHash,
        updatedAt: new Date(),
      },
    });
  }

  private mapCatalogItem(row: any): CatalogItem {
    return {
      id: row.id,
      organizationId: row.organizationId,
      dataSourceId: row.dataSourceId,
      externalId: row.externalId,
      sku: row.sku,
      name: row.name,
      description: row.description,
      category: row.category,
      unit: row.unit,
      priceMinor: row.priceMinor ? BigInt(row.priceMinor) : null,
      currency: row.currency,
      attributes: row.attributes,
      status: row.status,
      sourceUpdatedAt: row.sourceUpdatedAt ? new Date(row.sourceUpdatedAt) : null,
      contentHash: row.contentHash,
      updatedAt: new Date(row.updatedAt),
    };
  }
}

// ---
// ---
// ---

export class DrizzleProjectRepository implements ProjectRepository {
  async listByOrganization(organizationId: string): Promise<Project[]> {
    const db = getDb();
    const rows = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.organizationId, organizationId));
    return rows.map((r: any) => this.mapProject(r));
  }

  async save(project: Project): Promise<void> {
    const db = getDb();
    await db.insert(schema.projects).values({
      id: project.id,
      organizationId: project.organizationId,
      name: project.name,
      kind: project.kind as any,
      status: project.status as any,
      metadata: project.metadata,
    }).onConflictDoUpdate({
      target: schema.projects.id,
      set: {
        name: project.name,
        kind: project.kind as any,
        status: project.status as any,
        metadata: project.metadata,
        updatedAt: new Date(),
      },
    });
  }

  private mapProject(row: any): Project {
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      kind: row.kind,
      status: row.status,
      metadata: row.metadata,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }
}

// ---
// ---
// ---

export class DrizzlePipelineStageRepository implements PipelineStageRepository {
  async listByOrganization(organizationId: string): Promise<PipelineStage[]> {
    const db = getDb();
    const rows = await db
      .select()
      .from(schema.pipelineStages)
      .where(eq(schema.pipelineStages.organizationId, organizationId))
      .orderBy(asc(schema.pipelineStages.position));
    return rows.map((r: any) => this.mapPipelineStage(r));
  }

  private mapPipelineStage(row: any): PipelineStage {
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      position: row.position,
      kind: row.kind,
    };
  }
}

// ---
// ---
// ---

export class DrizzleSecretRepository implements SecretRepository {
  async getByName(
    organizationId: string,
    name: string,
  ): Promise<Secret | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(schema.secrets)
      .where(and(
        eq(schema.secrets.organizationId, organizationId),
        eq(schema.secrets.name, name),
        sql`${schema.secrets.revokedAt} IS NULL`,
      ));
    return row ? this.mapSecret(row) : null;
  }

  async save(
    secret: Omit<Secret, "id" | "createdAt">,
  ): Promise<string> {
    const db = getDb();
    const [row] = await db.insert(schema.secrets).values({
      ...secret,
      ciphertext: (secret.ciphertext as Buffer).toString("base64"),
      iv: (secret.iv as Buffer).toString("base64"),
      authTag: (secret.authTag as Buffer).toString("base64"),
      ownerType: "platform",
      ownerId: null,
    }).returning({ id: schema.secrets.id });
    if (!row) throw new Error("Failed to insert secret");
    return row.id;
  }

  private mapSecret(row: any): Secret {
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      ciphertext: Buffer.from(row.ciphertext, "base64"),
      iv: Buffer.from(row.iv, "base64"),
      authTag: Buffer.from(row.authTag, "base64"),
      keyVersion: row.keyVersion,
      fingerprint: row.fingerprint,
    };
  }
}
