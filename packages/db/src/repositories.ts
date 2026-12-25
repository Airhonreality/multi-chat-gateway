import { eq, and, sql, ilike, or, lt, asc, desc, inArray, type AnyColumn, type SQL } from "drizzle-orm";
import { marcaDeEventoGuardado, type IdGenerator } from "@agency/core";
import { fechaContable, sqlSiEnRango } from "./ultimo-mensaje";
import type {
  AiDraftReads,
  ConversationRepository,
  MessageRepository,
  MessageReceiptRepository,
  OutboxRepository,
  InboundEventRepository,
  ContactRepository,
  ContactIdentityRepository,
  AiRunRepository,
  AiDraftRepository,
  AiBudgetPort,
  AiRunDedupePort,
  CatalogRepository,
  ProjectRepository,
  PipelineStageRepository,
  QuoteRepository,
  SecretRepository,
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
  Quote,
  QuoteLine,
  Secret,
  DeliveryReceipt,
  PageRequest,
  PendingReceipt,
} from "@agency/core";
import { assertPageRequest } from "@agency/core";
import type { MessageStatus } from "@agency/contracts";
import { type Db, type Tx, withTenant } from "./connection";
import * as schema from "./schema";
import { createCrmRepositories } from "./crm-repositories";
import { asignacionesNombre, nombreCandidato, nombreRealWhatsapp } from "./nombre-whatsapp";

/*
 * Convención de acceso:
 * - Métodos con organizationId (o con una fila que lo lleva) se ejecutan con `withTenant`:
 *   el rol de aplicación y el contexto `app.organization_id` aplican RLS.
 * - Métodos de sistema sin organización (relay del outbox, reconciliación de eventos,
 *   actualizaciones por id de jobs) usan la conexión de servicio `db`. En producción
 *   deben ir por un rol de servicio separado y auditado (docs/02-datos.md, sección 11).
 */

type ConversationRow = typeof schema.conversations.$inferSelect;
type MessageRow = typeof schema.messages.$inferSelect;
type OutboxRow = typeof schema.outbox.$inferSelect;
type InboundRow = typeof schema.inboundEvents.$inferSelect;
type ContactRow = typeof schema.contacts.$inferSelect;
type AiRunRow = typeof schema.aiRuns.$inferSelect;
type AiDraftRow = typeof schema.aiDrafts.$inferSelect;
type CatalogRow = typeof schema.catalogItems.$inferSelect;
type ProjectRow = typeof schema.projects.$inferSelect;
type StageRow = typeof schema.pipelineStages.$inferSelect;
type SecretRow = typeof schema.secrets.$inferSelect;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Condición keyset (sortAt desc, id desc): filas estrictamente posteriores al cursor. La clave se
 * trunca a milisegundos, igual que la comparación en JS (core/pagination.ts).
 */
function keysetAfter(sortAt: SQL, id: AnyColumn, page?: PageRequest): SQL | undefined {
  const after = page?.after;
  if (!after) return undefined;
  const at = sql`${after.sortAt.toISOString()}::timestamptz`;
  return or(sql`${sortAt} < ${at}`, and(sql`${sortAt} = ${at}`, lt(id, after.id)));
}

// ---------------------------------------------------------------------------
// Conversaciones
// ---------------------------------------------------------------------------

/**
 * Clave de orden de las conversaciones (§3.7, D111, H5): la hora de actividad de WhatsApp (wa_conversation_timestamp) si
 * existe; si no, la del último mensaje; si no hay, la de creación. En milisegundos. Las tres columnas son timestamptz y el
 * gateway ya normaliza la hora de WhatsApp (segundos) a ms antes de guardarla. La bandeja y la vista de progreso la usan
 * tal cual, con id descendente como desempate: una sola clave. Espejo en JS: conversationSortAt (packages/core/src/domain.ts).
 */
export const claveOrdenConversacion = sql`date_trunc('milliseconds', coalesce(${schema.conversations.waConversationTimestamp}, ${schema.conversations.lastMessageAt}, ${schema.conversations.createdAt}))`;

export class DrizzleConversationRepository implements ConversationRepository {
  constructor(private readonly db: Db) {}

  async findById(id: string, organizationId: string): Promise<Conversation | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.conversations)
        .where(eq(schema.conversations.id, id));
      return row ? mapConversation(row) : null;
    });
  }

  async channelProviderOf(id: string, organizationId: string): Promise<string | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select({ provider: schema.channels.provider })
        .from(schema.conversations)
        .innerJoin(schema.channels, eq(schema.channels.id, schema.conversations.channelId))
        .where(and(eq(schema.conversations.id, id), eq(schema.conversations.organizationId, organizationId)))
        .limit(1);
      return row?.provider ?? null;
    });
  }

  /**
   * Bandeja: orden por último mensaje (o creación si no hay mensajes) desc y luego id desc. Con
   * `page`, keyset sobre esa misma clave; sin `page`, todas las conversaciones de la organización.
   */
  async listByOrganization(organizationId: string, page?: PageRequest): Promise<Conversation[]> {
    if (page) assertPageRequest(page);
    const c = schema.conversations;
    const sortAt = claveOrdenConversacion;
    return withTenant(this.db, organizationId, async (tx) => {
      const base = tx
        .select()
        .from(c)
        .where(and(eq(c.organizationId, organizationId), keysetAfter(sortAt, c.id, page)))
        .orderBy(desc(sortAt), desc(c.id));
      const rows = page ? await base.limit(page.limit) : await base;
      return rows.map(mapConversation);
    });
  }

  /**
   * Bandeja (D111, D122, H1, H5): fijados primero (pinned_at desc), después la clave de actividad (hora de WhatsApp, o último mensaje) desc y id desc (compararBandeja).
   * Oculta las archivadas (H5) y las conversaciones que solo tienen avisos de sistema (content_type `system`, H1). Un chat
   * sin ningún mensaje sigue visible. Nada se borra: se oculta de la lista. El filtro va en la consulta, no en memoria.
   */
  async listBandeja(organizationId: string): Promise<Conversation[]> {
    const c = schema.conversations;
    const m = schema.messages;
    const sortAt = claveOrdenConversacion;
    const tieneMensajeReal = sql`exists (select 1 from ${m} where ${m.conversationId} = ${c.id} and ${m.contentType} <> 'system')`;
    const sinMensajes = sql`not exists (select 1 from ${m} where ${m.conversationId} = ${c.id})`;
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(c)
        .where(and(eq(c.organizationId, organizationId), eq(c.archived, false), or(tieneMensajeReal, sinMensajes)))
        // Fijados primero: `is null` vale false para los fijados, así que sort asc los pone antes.
        .orderBy(sql`(${c.pinnedAt} is null)`, desc(c.pinnedAt), desc(sortAt), desc(c.id));
      return rows.map(mapConversation);
    });
  }

  /**
   * Conversaciones del canal con fijado (pinned_at no nulo), archivadas o no. Una sola lectura dentro del tenant.
   */
  async listPinnedByChannel(organizationId: string, channelId: string): Promise<Conversation[]> {
    const c = schema.conversations;
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(c)
        .where(and(eq(c.organizationId, organizationId), eq(c.channelId, channelId), sql`${c.pinnedAt} is not null`));
      return rows.map(mapConversation);
    });
  }

  /**
   * Estado del chat en WhatsApp (H5) y estado de importación del historial. Solo escribe las columnas que llegan; no toca
   * version, no leídas ni la hora del último mensaje (D97).
   */
  async registrarEstadoChat(
    id: string,
    organizationId: string,
    estado: { pinnedAt?: Date | null; archived?: boolean; waConversationTimestamp?: Date | null; historyState?: "pending" | "importing" | "complete" | "partial" | "paused" | "failed" },
  ): Promise<void> {
    const set: Partial<typeof schema.conversations.$inferInsert> = {};
    if (estado.pinnedAt !== undefined) set.pinnedAt = estado.pinnedAt;
    if (estado.archived !== undefined) set.archived = estado.archived;
    if (estado.waConversationTimestamp !== undefined) set.waConversationTimestamp = estado.waConversationTimestamp;
    if (estado.historyState !== undefined) {
      set.historyState = estado.historyState;
      set.updatedAt = new Date();
    }
    if (Object.keys(set).length === 0) return;
    await withTenant(this.db, organizationId, async (tx) => {
      await tx
        .update(schema.conversations)
        .set(set)
        .where(and(eq(schema.conversations.id, id), eq(schema.conversations.organizationId, organizationId)));
    });
  }

  /** Búsqueda de sistema: la identidad ya implica canal y, por tanto, organización. */
  async findByChannelIdentity(channelId: string, identityId: string): Promise<Conversation | null> {
    const [row] = await this.db
      .select()
      .from(schema.conversations)
      .where(and(
        eq(schema.conversations.channelId, channelId),
        eq(schema.conversations.identityId, identityId),
      ));
    return row ? mapConversation(row) : null;
  }

  /**
   * Hora del último mensaje (C8, D95, D69): una sola sentencia, greatest sobre la columna. No lee la fila ni escribe
   * lastSeq, version ni el resto, así que una escritura concurrente no se pisa. Fuera de rango no cambia nada.
   */
  async avanzarUltimoMensaje(id: string, organizationId: string, instante: Date): Promise<void> {
    const c = schema.conversations;
    await withTenant(this.db, organizationId, (tx) =>
      tx
        .update(c)
        .set({
          lastMessageAt: sql`greatest(${c.lastMessageAt}, ${sqlSiEnRango(sql`${instante.toISOString()}::timestamptz`)})`,
        })
        .where(and(eq(c.id, id), eq(c.organizationId, organizationId))),
    );
  }

  /**
   * Un mensaje del cliente ya reservado (incrementSeqAndVersion ya tomó la fila): una sola sentencia que suma la no
   * leída, deja la conversación abierta y fija la hora de entrada (solo sube) y la del último mensaje (solo si cae en
   * rango, D69). No lee la fila ni mueve version ni lastSeq (D97).
   */
  async registrarEntrante(id: string, organizationId: string, entrante: { occurredAt: Date; now: Date }): Promise<void> {
    const c = schema.conversations;
    const instante = sql`${entrante.occurredAt.toISOString()}::timestamptz`;
    await withTenant(this.db, organizationId, (tx) =>
      tx
        .update(c)
        .set({
          unreadCount: sql`${c.unreadCount} + 1`,
          lastInboundAt: sql`greatest(${c.lastInboundAt}, ${instante})`,
          lastMessageAt: sql`greatest(${c.lastMessageAt}, ${sqlSiEnRango(instante)})`,
          status: "open",
          updatedAt: entrante.now,
        })
        .where(and(eq(c.id, id), eq(c.organizationId, organizationId))),
    );
  }

  /**
   * CAS del seq de la reconciliación (reorderConversationHistory): fija lastSeq solo si la fila sigue en la versión
   * leída, y no mueve version. Devuelve false, sin escribir, si otra escritura cambió la conversación (D97).
   */
  async setLastSeqIfVersion(id: string, organizationId: string, expectedVersion: number, lastSeq: number): Promise<boolean> {
    const c = schema.conversations;
    const filas = await withTenant(this.db, organizationId, (tx) =>
      tx
        .update(c)
        .set({ lastSeq, updatedAt: new Date() })
        .where(and(eq(c.id, id), eq(c.organizationId, organizationId), eq(c.version, expectedVersion)))
        .returning({ id: c.id }),
    );
    return filas.length > 0;
  }

  /** Asigna el operador (o lo quita con null) sin tocar version, lastSeq, no leídas ni modo (D97). */
  async setAssignee(id: string, organizationId: string, membershipId: string | null): Promise<void> {
    const c = schema.conversations;
    await withTenant(this.db, organizationId, (tx) =>
      tx
        .update(c)
        .set({ assigneeMembershipId: membershipId, updatedAt: new Date() })
        .where(and(eq(c.id, id), eq(c.organizationId, organizationId))),
    );
  }

  /**
   * Reemplaza la fila entera de la conversación, también sus campos de control (estado, no leídas, modo automático,
   * versión, último seq, asignación y última entrada). Solo lo usa la siembra de fixtures (D99): el código de producción
   * cambia esos campos con sus operaciones explícitas, nunca con esta.
   */
  async sembrar(conversation: Conversation): Promise<void> {
    const valores = valoresDeConversacion(conversation);
    // La clave (id y organización) no cambia en el conflicto: solo se reescribe lo demás de la fila.
    const { id, organizationId, ...cambiables } = valores;
    await withTenant(this.db, conversation.organizationId, async (tx) => {
      await tx
        .insert(schema.conversations)
        .values(valores)
        .onConflictDoUpdate({ target: schema.conversations.id, set: cambiables });
    });
  }

  async save(conversation: Conversation): Promise<void> {
    const nombreChat = nombreCandidato(conversation.chatDisplayName, conversation.chatDisplayNameRango, conversation.chatDisplayNameMarca);
    const sustitucionChat =
      nombreChat === null
        ? null
        : asignacionesNombre(nombreChat, {
            texto: schema.conversations.chatDisplayName,
            rango: schema.conversations.chatDisplayNameRango,
            marca: schema.conversations.chatDisplayNameMarca,
          });
    await withTenant(this.db, conversation.organizationId, async (tx) => {
      await tx
        .insert(schema.conversations)
        .values(valoresDeConversacion(conversation))
        .onConflictDoUpdate({
          target: schema.conversations.id,
          // Solo lo que no compite con otras escrituras (D97). version, lastSeq, unreadCount, automode, automodeReason,
          // assigneeMembershipId, status y lastInboundAt los cambian sus operaciones (CAS o atómicas, abajo): un objeto
          // leído antes no puede pisarlos. La hora del último mensaje nunca retrocede ni toma una marca fuera de rango (D69).
          set: {
            lastMessageAt: sql`greatest(${schema.conversations.lastMessageAt}, ${sqlSiEnRango(sql`excluded.last_message_at`)})`,
            // Un nombre de chat sustituye al guardado solo si gana la regla de DP2; un objeto sin nombre no borra el que ya hay.
            ...(sustitucionChat === null
              ? {}
              : {
                  chatDisplayName: sustitucionChat.texto,
                  chatDisplayNameRango: sustitucionChat.rango,
                  chatDisplayNameMarca: sustitucionChat.marca,
                }),
            updatedAt: new Date(),
          },
        });
    });
  }

  /**
   * CAS: avanza `version` y `last_seq` solo si la fila sigue en el estado leído.
   * Devuelve null si no hubo filas afectadas (versión obsoleta o automode distinto).
   */
  async incrementSeqAndVersion(
    id: string,
    organizationId: string,
    expectedVersion: number | null,
    automode?: "AI_ON" | null,
  ): Promise<{ lastSeq: number; version: number } | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const res = await casAdvanceConversation(tx, {
        id,
        organizationId,
        expectedVersion,
        requireAiOn: automode === "AI_ON",
      });
      return res ? { lastSeq: res.lastSeq, version: res.version } : null;
    });
  }

  /**
   * CAS del cambio de modo: `UPDATE ... WHERE version = $expected`. Si no hay filas afectadas,
   * hubo conflicto y se devuelve null sin modificar nada.
   */
  async setAutomodeIfVersion(
    id: string,
    organizationId: string,
    expectedVersion: number,
    automode: "AI_ON" | "HUMAN",
    reason: string | null,
  ): Promise<{ version: number } | null> {
    return withTenant(this.db, organizationId, (tx) =>
      setAutomodeIfVersionInTx(tx, { id, organizationId, expectedVersion, automode, reason }),
    );
  }
}

/**
 * CAS del cambio de modo dentro de una transacción ya abierta con contexto de tenant. Avanza
 * `version` solo si la fila sigue en `expectedVersion`. Lo usan `setAutomodeIfVersion` y
 * `dispatchInTx` (envío manual con IA activa, D-15).
 */
export async function setAutomodeIfVersionInTx(
  tx: Tx,
  args: {
    id: string;
    organizationId: string;
    expectedVersion: number;
    automode: "AI_ON" | "HUMAN";
    reason: string | null;
  },
): Promise<{ version: number } | null> {
  const now = new Date();
  const rows = await tx
    .update(schema.conversations)
    .set({
      automode: args.automode,
      automodeReason: args.reason,
      automodeChangedAt: now,
      version: sql`${schema.conversations.version} + 1`,
      updatedAt: now,
    })
    .where(and(
      eq(schema.conversations.id, args.id),
      eq(schema.conversations.organizationId, args.organizationId),
      eq(schema.conversations.version, args.expectedVersion),
    ))
    .returning({ version: schema.conversations.version });
  const [row] = rows;
  return row ? { version: Number(row.version) } : null;
}

/** Paso CAS reutilizable dentro de una transacción ya abierta con contexto de tenant. */
export async function casAdvanceConversation(
  tx: Tx,
  args: {
    id: string;
    organizationId: string;
    expectedVersion: number | null;
    requireAiOn: boolean;
  },
): Promise<{ lastSeq: number; version: number; rowCount: number } | null> {
  const conditions = [
    eq(schema.conversations.id, args.id),
    eq(schema.conversations.organizationId, args.organizationId),
  ];
  if (args.expectedVersion !== null) {
    conditions.push(eq(schema.conversations.version, args.expectedVersion));
  }
  if (args.requireAiOn) {
    conditions.push(eq(schema.conversations.automode, "AI_ON"));
  }

  const rows = await tx
    .update(schema.conversations)
    .set({
      version: sql`${schema.conversations.version} + 1`,
      lastSeq: sql`${schema.conversations.lastSeq} + 1`,
      updatedAt: new Date(),
    })
    .where(and(...conditions))
    .returning({ lastSeq: schema.conversations.lastSeq, version: schema.conversations.version });

  const [row] = rows;
  if (!row) return null;
  return { lastSeq: Number(row.lastSeq), version: Number(row.version), rowCount: rows.length };
}

/**
 * Valores de la fila de una conversación: los que escribe el INSERT de save() y los que reemplaza sembrar() (D99).
 * El nombre del chat pasa por la regla DP2 antes de escribirse.
 */
function valoresDeConversacion(conversation: Conversation) {
  const nombreChat = nombreCandidato(conversation.chatDisplayName, conversation.chatDisplayNameRango, conversation.chatDisplayNameMarca);
  return {
    id: conversation.id,
    organizationId: conversation.organizationId,
    channelId: conversation.channelId,
    contactId: conversation.contactId,
    identityId: conversation.identityId,
    automode: conversation.automode,
    automodeReason: conversation.automodeReason,
    version: conversation.version,
    lastSeq: conversation.lastSeq,
    lastMessageAt: fechaContable(conversation.lastMessageAt),
    lastInboundAt: conversation.lastInboundAt,
    assigneeMembershipId: conversation.assigneeMembershipId,
    status: conversation.status,
    unreadCount: conversation.unreadCount,
    chatJid: conversation.chatJid ?? null,
    chatKind: conversation.chatKind ?? null,
    chatDisplayName: nombreChat?.texto ?? null,
    chatDisplayNameRango: nombreChat?.rango ?? null,
    chatDisplayNameMarca: nombreChat?.marca ?? null,
    // La hora de creación la fija la aplicación (reloj inyectado), como en el mock: la bandeja la ordena por ella.
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
  };
}

function mapConversation(row: ConversationRow): Conversation {
  return {
    chatJid: row.chatJid ?? null,
    ...(row.chatKind ? { chatKind: row.chatKind } : {}),
    chatDisplayName: row.chatDisplayName ?? null,
  chatDisplayNameRango: row.chatDisplayNameRango ?? null,
  chatDisplayNameMarca: row.chatDisplayNameMarca ?? null,
    pinnedAt: row.pinnedAt ?? null,
    archived: row.archived,
    waConversationTimestamp: row.waConversationTimestamp ?? null,
    id: row.id,
    organizationId: row.organizationId,
    channelId: row.channelId,
    contactId: row.contactId,
    identityId: row.identityId,
    automode: row.automode,
    automodeReason: row.automodeReason,
    version: Number(row.version),
    lastSeq: Number(row.lastSeq),
    lastMessageAt: row.lastMessageAt,
    lastInboundAt: row.lastInboundAt,
    assigneeMembershipId: row.assigneeMembershipId,
    status: row.status,
    unreadCount: row.unreadCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Mensajes
// ---------------------------------------------------------------------------

export class DrizzleMessageRepository implements MessageRepository {
  constructor(private readonly db: Db) {}

  async findById(id: string, organizationId: string): Promise<Message | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx.select().from(schema.messages).where(eq(schema.messages.id, id));
      return row ? mapMessage(row) : null;
    });
  }

  async findByConversation(conversationId: string, organizationId: string): Promise<Message[]> {
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.conversationId, conversationId))
        .orderBy(asc(schema.messages.seq));
      return rows.map(mapMessage);
    });
  }

  /**
   * Inserción idempotente: `unique (conversation_id, client_ref)`. Un reintento con la
   * misma clave no crea una segunda fila ni altera la existente (doc 02, sección 10).
   */
  async save(message: Message): Promise<void> {
    await withTenant(this.db, message.organizationId, async (tx) => {
      await tx
        .insert(schema.messages)
        .values({
          id: message.id,
          organizationId: message.organizationId,
          conversationId: message.conversationId,
          channelId: sql`(select channel_id from conversations where id = ${message.conversationId})`,
          seq: message.seq,
          direction: message.direction,
          authorType: message.authorType,
          authorMembershipId: message.authorMembershipId,
          aiRunId: message.aiRunId,
          contentType: message.contentType as MessageRow["contentType"],
          body: message.body,
          content: message.content,
          status: message.status,
          providerMessageId: message.providerMessageId,
          clientRef: message.clientRef,
          error: message.error,
          sentAt: message.sentAt,
          deliveredAt: message.deliveredAt,
          readAt: message.readAt,
          createdAt: message.createdAt,
          // Campos de historial (opcionales en vivo: sin valor, la columna usa su default).
          origin: message.origin,
          occurredAt: message.occurredAt ?? null,
          senderJid: message.senderJid ?? null,
          senderDisplayName: message.senderDisplayName ?? null,
          quotedProviderMessageId: message.quotedProviderMessageId ?? null,
          editedAt: message.editedAt ?? null,
          deletedAt: message.deletedAt ?? null,
        })
        .onConflictDoNothing({ target: [schema.messages.conversationId, schema.messages.clientRef] });
    });
  }

  async updateStatus(
    id: string,
    organizationId: string,
    status: MessageStatus,
    providerMessageId?: string | null,
    error?: unknown | null,
  ): Promise<void> {
    const patch: Partial<typeof schema.messages.$inferInsert> = { status };
    if (providerMessageId !== undefined) patch.providerMessageId = providerMessageId;
    if (error !== undefined) patch.error = error;
    await withTenant(this.db, organizationId, (tx) =>
      tx.update(schema.messages).set(patch).where(eq(schema.messages.id, id)),
    );
  }
}

export function mapMessage(row: MessageRow): Message {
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
    sentAt: row.sentAt,
    deliveredAt: row.deliveredAt,
    readAt: row.readAt,
    createdAt: row.createdAt,
    origin: row.origin,
    occurredAt: row.occurredAt ?? null,
    senderJid: row.senderJid ?? null,
    senderDisplayName: row.senderDisplayName ?? null,
    quotedProviderMessageId: row.quotedProviderMessageId ?? null,
    editedAt: row.editedAt ?? null,
    deletedAt: row.deletedAt ?? null,
  };
}

// ---------------------------------------------------------------------------
// Outbox
// ---------------------------------------------------------------------------

export class DrizzleOutboxRepository implements OutboxRepository {
  constructor(private readonly db: Db) {}

  /**
   * Reclamo del relay (sistema, entre organizaciones). Toma pendientes y reintentos vencidos, y también
   * leases de `claimed` ya vencidos (un worker que murió sin liberar el item). Todo en una transacción:
   * `FOR UPDATE SKIP LOCKED` evita que dos workers reclamen la misma fila, y el estado previo permite
   * saber si el reclamo recupera un lease vencido (`leaseRecovered`).
   */
  async claimPending(limit: number, claimedBy: string, ttlSeconds: number): Promise<ClaimedOutboxItem[]> {
    const claimedUntil = new Date(Date.now() + ttlSeconds * 1000);
    return this.db.transaction(async (tx) => {
      const candidatos = await tx
        .select({ id: schema.outbox.id, status: schema.outbox.status })
        .from(schema.outbox)
        .where(
          sql`(${schema.outbox.status} in ('pending', 'retry') and ${schema.outbox.nextAttemptAt} <= now())
            or (${schema.outbox.status} = 'claimed' and ${schema.outbox.claimedUntil} <= now())`,
        )
        .orderBy(asc(schema.outbox.nextAttemptAt))
        .limit(limit)
        .for("update", { skipLocked: true });
      if (candidatos.length === 0) return [];
      const estadoPrevio = new Map(candidatos.map((c) => [c.id, c.status]));
      const rows = await tx
        .update(schema.outbox)
        .set({ status: "claimed", claimedBy, claimedUntil })
        .where(inArray(schema.outbox.id, [...estadoPrevio.keys()]))
        .returning();
      return rows
        .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
        .map((row) => ({ ...mapOutboxItem(row), leaseRecovered: estadoPrevio.get(row.id) === "claimed" }));
    });
  }

  async markDone(id: string): Promise<void> {
    await this.db
      .update(schema.outbox)
      .set({ status: "done", claimedBy: null, claimedUntil: null, updatedAt: new Date() })
      .where(eq(schema.outbox.id, id));
  }

  async markRetry(id: string, nextAttemptAt: Date, error?: unknown | null): Promise<void> {
    await this.db
      .update(schema.outbox)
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
    await this.db
      .update(schema.outbox)
      .set({
        status: "dead",
        lastError: error ?? null,
        claimedBy: null,
        claimedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.outbox.id, id));
  }

  /**
   * Inserción idempotente por `(kind, dedupe_key)`. Si ya existe, devuelve el id existente
   * y no crea otra fila.
   */
  async insert(item: Omit<OutboxItem, "id" | "createdAt" | "updatedAt">): Promise<string> {
    return withTenant(this.db, item.organizationId, async (tx) => {
      const [created] = await tx
        .insert(schema.outbox)
        .values({
          organizationId: item.organizationId,
          aggregateType: item.aggregateType,
          aggregateId: item.aggregateId,
          kind: item.kind,
          payload: item.payload,
          dedupeKey: item.dedupeKey,
          status: item.status,
          attempts: item.attempts,
          nextAttemptAt: item.nextAttemptAt,
          claimedBy: null,
          claimedUntil: null,
          lastError: null,
        })
        .onConflictDoNothing({ target: [schema.outbox.kind, schema.outbox.dedupeKey] })
        .returning({ id: schema.outbox.id });
      if (created) return created.id;

      const [existing] = await tx
        .select({ id: schema.outbox.id })
        .from(schema.outbox)
        .where(and(eq(schema.outbox.kind, item.kind), eq(schema.outbox.dedupeKey, item.dedupeKey)));
      if (!existing) throw new Error("outbox: conflicto sin fila existente");
      return existing.id;
    });
  }
}

function mapOutboxItem(row: OutboxRow): OutboxItem {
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
    nextAttemptAt: row.nextAttemptAt,
    claimedBy: row.claimedBy,
    claimedUntil: row.claimedUntil,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Eventos de entrada (idempotencia de ingesta)
// ---------------------------------------------------------------------------

export class DrizzleInboundEventRepository implements InboundEventRepository {
  constructor(private readonly db: Db) {}

  /** Un solo `INSERT ... ON CONFLICT DO NOTHING`: sin ventana entre comprobar e insertar. */
  async insertIdempotent(
    event: Omit<InboundEvent, "id" | "receivedAt" | "attempts" | "lastError">,
  ): Promise<{ inserted: boolean; id: string }> {
    return withTenant(this.db, event.organizationId, async (tx) => {
      const [created] = await tx
        .insert(schema.inboundEvents)
        .values({
          organizationId: event.organizationId,
          channelId: event.channelId,
          providerEventId: event.providerEventId,
          payloadRaw: event.payloadRaw,
          signatureVerified: event.signatureVerified,
          receivedAt: new Date(),
          processedAt: null,
          attempts: 0,
          lastError: null,
        })
        .onConflictDoNothing({ target: [schema.inboundEvents.channelId, schema.inboundEvents.providerEventId] })
        .returning({ id: schema.inboundEvents.id });
      if (created) return { inserted: true, id: created.id };

      const [existing] = await tx
        .select({ id: schema.inboundEvents.id })
        .from(schema.inboundEvents)
        .where(and(
          eq(schema.inboundEvents.channelId, event.channelId),
          eq(schema.inboundEvents.providerEventId, event.providerEventId),
        ));
      if (!existing) throw new Error("inbound_events: conflicto sin fila existente");
      return { inserted: false, id: existing.id };
    });
  }

  async markProcessed(id: string): Promise<void> {
    await this.db
      .update(schema.inboundEvents)
      .set({ processedAt: new Date() })
      .where(eq(schema.inboundEvents.id, id));
  }

  /**
   * Hora del mensaje en WhatsApp de los eventos guardados (H2): el `occurredAt` del payload, si es una fecha válida.
   * Los ids sin marca válida no aparecen en el mapa.
   */
  async marcasDeOcurrencia(organizationId: string, providerEventIds: readonly string[]): Promise<Map<string, Date>> {
    const marcas = new Map<string, Date>();
    if (providerEventIds.length === 0) return marcas;
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select({ providerEventId: schema.inboundEvents.providerEventId, payloadRaw: schema.inboundEvents.payloadRaw })
        .from(schema.inboundEvents)
        .where(and(
          eq(schema.inboundEvents.organizationId, organizationId),
          inArray(schema.inboundEvents.providerEventId, [...providerEventIds]),
        ));
      for (const row of rows) {
        const marca = marcaDeEventoGuardado(row.payloadRaw);
        if (marca) marcas.set(row.providerEventId, marca);
      }
      return marcas;
    });
  }

  /** Sistema: reintentos de eventos pendientes entre organizaciones. */
  async findUnprocessed(olderThanMinutes: number): Promise<InboundEvent[]> {
    const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);
    const rows = await this.db
      .select()
      .from(schema.inboundEvents)
      .where(and(
        sql`${schema.inboundEvents.processedAt} is null`,
        // Fecha como texto ISO con cast: un Date suelto en sql`` no lo serializa postgres.js (prepare: false).
        sql`${schema.inboundEvents.receivedAt} < ${cutoff.toISOString()}::timestamptz`,
      ));
    return rows.map(mapInboundEvent);
  }
}

function mapInboundEvent(row: InboundRow): InboundEvent {
  return {
    id: row.id,
    organizationId: row.organizationId,
    channelId: row.channelId,
    providerEventId: row.providerEventId,
    payloadRaw: row.payloadRaw,
    signatureVerified: row.signatureVerified,
    receivedAt: row.receivedAt,
    processedAt: row.processedAt,
    attempts: row.attempts,
    lastError: row.lastError,
  };
}

// ---------------------------------------------------------------------------
// Contactos
// ---------------------------------------------------------------------------

/**
 * Identidades alternativas de contacto (contact_identities): guarda el @lid de un contacto cuyo
 * número ya es conocido. Idempotente por (canal, id externo): si el id ya existe no lo cambia.
 */
export class DrizzleContactIdentityRepository implements ContactIdentityRepository {
  /** Sin `ids`, el id lo pone la base (default de la columna). Con `ids` (replay), el id lo da el generador inyectado. */
  constructor(
    private readonly db: Db,
    private readonly ids?: IdGenerator,
  ) {}

  async saveAlias(input: {
    organizationId: string;
    contactId: string;
    channelId: string;
    externalId: string;
    seenAt: Date;
  }): Promise<void> {
    await withTenant(this.db, input.organizationId, (tx) =>
      tx
        .insert(schema.contactIdentities)
        .values({
          ...(this.ids ? { id: this.ids.next() } : {}),
          organizationId: input.organizationId,
          contactId: input.contactId,
          channelId: input.channelId,
          externalId: input.externalId,
          firstSeenAt: input.seenAt,
          lastSeenAt: input.seenAt,
        })
        .onConflictDoNothing({ target: [schema.contactIdentities.channelId, schema.contactIdentities.externalId] }),
    );
  }

  async findContactIdByExternalId(input: {
    organizationId: string;
    channelId: string;
    externalId: string;
  }): Promise<string | null> {
    return withTenant(this.db, input.organizationId, async (tx) => {
      const [row] = await tx
        .select({ contactId: schema.contactIdentities.contactId })
        .from(schema.contactIdentities)
        .where(and(
          eq(schema.contactIdentities.channelId, input.channelId),
          eq(schema.contactIdentities.externalId, input.externalId),
        ))
        .limit(1);
      return row?.contactId ?? null;
    });
  }
}

export class DrizzleContactRepository implements ContactRepository {
  constructor(private readonly db: Db) {}

  async findById(id: string, organizationId: string): Promise<Contact | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx.select().from(schema.contacts).where(eq(schema.contacts.id, id));
      return row ? mapContact(row) : null;
    });
  }

  async findByPhoneE164(phoneE164: string, organizationId: string): Promise<Contact | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.contacts)
        .where(and(eq(schema.contacts.organizationId, organizationId), eq(schema.contacts.phoneE164, phoneE164)));
      return row ? mapContact(row) : null;
    });
  }

  async upsert(contact: Contact): Promise<void> {
    // Rango y marca solo acompañan a un nombre real: sin nombre real la fila no tiene rango ni marca.
    const nombre = nombreCandidato(contact.displayName, contact.displayNameRango, contact.displayNameMarca);
    const nombreReal = nombre?.texto ?? null;
    const sustitucion =
      nombre === null
        ? null
        : asignacionesNombre(nombre, {
            texto: schema.contacts.displayName,
            rango: schema.contacts.displayNameRango,
            marca: schema.contacts.displayNameMarca,
          });
    const camposSinNombre = {
      phoneE164: contact.phoneE164,
      email: contact.email,
      tags: contact.tags,
      stageId: contact.stageId,
      projectId: contact.projectId,
      segment: contact.segment as ContactRow["segment"],
      notesPinned: contact.notesPinned,
      ownerMembershipId: contact.ownerMembershipId ?? null,
    };
    const values = {
      id: contact.id,
      organizationId: contact.organizationId,
      // Sin nombre real el campo queda vacío (la UI muestra el teléfono); nunca un handle ni un número.
      displayName: nombre?.texto ?? "",
      displayNameRango: nombre?.rango ?? null,
      displayNameMarca: nombre?.marca ?? null,
      ...camposSinNombre,
    };
    await withTenant(this.db, contact.organizationId, async (tx) => {
      await tx
        .insert(schema.contacts)
        .values(values)
        .onConflictDoUpdate({
          target: schema.contacts.id,
          set: {
            ...camposSinNombre,
            // Un nombre real sustituye al guardado solo si gana la regla de DP2. Sin nombre real la fila conserva el suyo:
            // nunca se escribe "" sobre un real (I-N1, AC7).
            ...(sustitucion === null
              ? {}
              : {
                  displayName: sustitucion.texto,
                  displayNameRango: sustitucion.rango,
                  displayNameMarca: sustitucion.marca,
                }),
            updatedAt: new Date(),
          },
        });
      if (nombreReal !== null) return;
      // Un provisional guardado antes (dato legado) se limpia como antes. La escritura solo afecta si el valor sigue
      // siendo el leído: si entre las dos sentencias llegó un nombre real, no se pisa.
      const [guardado] = await tx
        .select({ displayName: schema.contacts.displayName })
        .from(schema.contacts)
        .where(and(eq(schema.contacts.id, contact.id), eq(schema.contacts.organizationId, contact.organizationId)));
      const previo = guardado?.displayName ?? "";
      if (previo === "" || nombreRealWhatsapp(previo) !== null) return;
      await tx
        .update(schema.contacts)
        .set({ displayName: "", displayNameRango: null, displayNameMarca: null })
        .where(and(eq(schema.contacts.id, contact.id), eq(schema.contacts.displayName, previo)));
    });
  }
}

function mapContact(row: ContactRow): Contact {
  return {
    id: row.id,
    organizationId: row.organizationId,
    displayName: row.displayName,
    displayNameRango: row.displayNameRango ?? null,
    displayNameMarca: row.displayNameMarca ?? null,
    phoneE164: row.phoneE164,
    email: row.email,
    tags: row.tags,
    stageId: row.stageId,
    projectId: row.projectId,
    segment: row.segment,
    notesPinned: row.notesPinned,
    ownerMembershipId: row.ownerMembershipId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// IA: ejecuciones y borradores
// ---------------------------------------------------------------------------

export class DrizzleAiRunRepository implements AiRunRepository {
  constructor(private readonly db: Db) {}

  async create(run: Omit<AiRun, "id" | "createdAt">): Promise<string> {
    return withTenant(this.db, run.organizationId, async (tx) => {
      const [row] = await tx
        .insert(schema.aiRuns)
        .values({
          organizationId: run.organizationId,
          conversationId: run.conversationId,
          triggeringMessageId: run.triggeringMessageId,
          stage: run.stage as AiRunRow["stage"],
          promptVersionId: run.promptVersionId,
          modelProfileId: run.modelProfileId,
          inputHash: run.inputHash,
          input: run.input,
          output: run.output,
          status: run.status as AiRunRow["status"],
          inputTokens: run.inputTokens,
          outputTokens: run.outputTokens,
          costMicroUsd: run.costMicroUsd === null ? null : Number(run.costMicroUsd),
          latencyMs: run.latencyMs,
          error: run.error,
          finishedAt: run.finishedAt,
        })
        .returning({ id: schema.aiRuns.id });
      if (!row) throw new Error("ai_runs: insert sin fila");
      return row.id;
    });
  }

  /** Sistema: actualización por id de ejecución (el id identifica la organización en el job). */
  async finish(
    id: string,
    patch: Partial<Pick<AiRun, "output" | "status" | "error" | "finishedAt" | "latencyMs" | "inputTokens" | "outputTokens" | "costMicroUsd">>,
  ): Promise<void> {
    const set: Partial<typeof schema.aiRuns.$inferInsert> = {};
    if (patch.output !== undefined) set.output = patch.output;
    if (patch.status !== undefined) set.status = patch.status as AiRunRow["status"];
    if (patch.error !== undefined) set.error = patch.error;
    if (patch.latencyMs !== undefined) set.latencyMs = patch.latencyMs;
    if (patch.inputTokens !== undefined) set.inputTokens = patch.inputTokens;
    if (patch.outputTokens !== undefined) set.outputTokens = patch.outputTokens;
    if (patch.costMicroUsd !== undefined) set.costMicroUsd = patch.costMicroUsd === null ? null : Number(patch.costMicroUsd);
    set.finishedAt = patch.finishedAt ?? (patch.status ? new Date() : undefined);
    await this.db.update(schema.aiRuns).set(set).where(eq(schema.aiRuns.id, id));
  }

  /** Ejecuciones en curso de una organización (lo usa findAutomodeConflicts del contenedor). */
  async listRunning(organizationId: string): Promise<AiRun[]> {
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(schema.aiRuns)
        .where(eq(schema.aiRuns.status, "running"));
      return rows.map(mapAiRun);
    });
  }
}

function mapAiRun(row: AiRunRow): AiRun {
  return {
    id: row.id,
    organizationId: row.organizationId,
    // La clave foránea admite null tras borrar la conversación; el dominio lo trata como texto presente.
    conversationId: row.conversationId ?? "",
    triggeringMessageId: row.triggeringMessageId,
    stage: row.stage,
    promptVersionId: row.promptVersionId,
    modelProfileId: row.modelProfileId,
    inputHash: row.inputHash,
    input: row.input,
    output: row.output,
    status: row.status,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    costMicroUsd: row.costMicroUsd === null ? null : BigInt(row.costMicroUsd),
    latencyMs: row.latencyMs,
    error: row.error,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
  };
}

export class DrizzleAiDraftRepository implements AiDraftRepository, AiDraftReads {
  constructor(private readonly db: Db) {}

  async create(draft: Omit<AiDraft, "id" | "createdAt">): Promise<string> {
    return withTenant(this.db, draft.organizationId, async (tx) => {
      const [row] = await tx
        .insert(schema.aiDrafts)
        .values({
          organizationId: draft.organizationId,
          conversationId: draft.conversationId,
          messageId: draft.messageId,
          aiRunId: draft.aiRunId,
          reason: draft.reason,
          body: draft.body,
          actions: draft.actions ?? {},
          status: draft.status as AiDraftRow["status"],
          decidedByMembershipId: draft.decidedByMembershipId,
          decidedAt: draft.decidedAt,
        })
        .returning({ id: schema.aiDrafts.id });
      if (!row) throw new Error("ai_drafts: insert sin fila");
      return row.id;
    });
  }

  /** Lectura para los casos de uso que deciden borradores (AiDraftReads). */
  async findById(id: string, organizationId: string): Promise<AiDraft | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx.select().from(schema.aiDrafts).where(eq(schema.aiDrafts.id, id));
      return row ? mapAiDraft(row) : null;
    });
  }

  /** Borradores de la conversación, del más reciente al más antiguo; keyset si hay página. */
  async listByConversation(conversationId: string, organizationId: string, page?: PageRequest): Promise<AiDraft[]> {
    if (page) assertPageRequest(page);
    const d = schema.aiDrafts;
    const sortAt = sql`date_trunc('milliseconds', ${d.createdAt})`;
    return withTenant(this.db, organizationId, async (tx) => {
      const base = tx
        .select()
        .from(d)
        .where(and(eq(d.conversationId, conversationId), keysetAfter(sortAt, d.id, page)))
        .orderBy(desc(sortAt), desc(d.id));
      const rows = page ? await base.limit(page.limit) : await base;
      return rows.map(mapAiDraft);
    });
  }

  /**
   * La firma del puerto no recibe organización. Se resuelve la organización del borrador con
   * una lectura de sistema por id y la escritura va dentro de su contexto de tenant, así RLS
   * vuelve a comprobar el aislamiento en el UPDATE.
   */
  async updateStatus(id: string, status: string, decidedBy?: string | null): Promise<void> {
    const [owner] = await this.db
      .select({ organizationId: schema.aiDrafts.organizationId })
      .from(schema.aiDrafts)
      .where(eq(schema.aiDrafts.id, id));
    if (!owner) return;
    await withTenant(this.db, owner.organizationId, (tx) =>
      tx
        .update(schema.aiDrafts)
        .set({
          status: status as AiDraftRow["status"],
          decidedByMembershipId: decidedBy ?? null,
          decidedAt: decidedBy ? new Date() : null,
        })
        .where(eq(schema.aiDrafts.id, id)),
    );
  }
}

function mapAiDraft(row: AiDraftRow): AiDraft {
  return {
    id: row.id,
    organizationId: row.organizationId,
    conversationId: row.conversationId,
    messageId: row.messageId,
    aiRunId: row.aiRunId,
    reason: row.reason,
    body: row.body,
    actions: row.actions,
    status: row.status,
    decidedByMembershipId: row.decidedByMembershipId,
    decidedAt: row.decidedAt,
    createdAt: row.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Catálogo
// ---------------------------------------------------------------------------

export class DrizzleCatalogRepository implements CatalogRepository {
  constructor(private readonly db: Db) {}

  async search(organizationId: string, query: string, limit: number = 10): Promise<CatalogItem[]> {
    const pattern = `%${escapeLike(query)}%`;
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(schema.catalogItems)
        .where(or(
          ilike(schema.catalogItems.name, pattern),
          ilike(schema.catalogItems.sku, pattern),
          ilike(schema.catalogItems.category, pattern),
        ))
        .orderBy(asc(schema.catalogItems.name))
        .limit(limit);
      return rows.map(mapCatalogItem);
    });
  }

  async getById(id: string, organizationId: string): Promise<CatalogItem | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx.select().from(schema.catalogItems).where(eq(schema.catalogItems.id, id));
      return row ? mapCatalogItem(row) : null;
    });
  }

  /** Upsert por id. El índice `(data_source_id, external_id)` protege las filas con fuente. */
  async upsert(item: Omit<CatalogItem, "updatedAt">): Promise<void> {
    const values = {
      id: item.id,
      organizationId: item.organizationId,
      dataSourceId: item.dataSourceId,
      externalId: item.externalId,
      sku: item.sku,
      name: item.name,
      description: item.description,
      category: item.category,
      unit: item.unit,
      priceMinor: item.priceMinor === null ? null : Number(item.priceMinor),
      currency: item.currency,
      attributes: item.attributes as Record<string, unknown>,
      status: item.status as CatalogRow["status"],
      sourceUpdatedAt: item.sourceUpdatedAt,
      contentHash: item.contentHash,
    };
    await withTenant(this.db, item.organizationId, (tx) =>
      tx
        .insert(schema.catalogItems)
        .values(values)
        .onConflictDoUpdate({
          target: schema.catalogItems.id,
          set: { ...values, updatedAt: new Date() },
        }),
    );
  }
}

function mapCatalogItem(row: CatalogRow): CatalogItem {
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
    priceMinor: row.priceMinor === null ? null : BigInt(row.priceMinor),
    currency: row.currency,
    attributes: row.attributes,
    status: row.status,
    sourceUpdatedAt: row.sourceUpdatedAt,
    contentHash: row.contentHash,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Proyectos, etapas y secretos
// ---------------------------------------------------------------------------

export class DrizzleProjectRepository implements ProjectRepository {
  constructor(private readonly db: Db) {}

  async listByOrganization(organizationId: string): Promise<Project[]> {
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(schema.projects)
        .orderBy(asc(schema.projects.name));
      return rows.map(mapProject);
    });
  }

  async save(project: Project): Promise<void> {
    const values = {
      id: project.id,
      organizationId: project.organizationId,
      name: project.name,
      kind: project.kind as ProjectRow["kind"],
      status: project.status as ProjectRow["status"],
      metadata: project.metadata as Record<string, unknown>,
      contactId: project.contactId ?? null,
      stageId: project.stageId ?? null,
    };
    await withTenant(this.db, project.organizationId, (tx) =>
      tx
        .insert(schema.projects)
        .values(values)
        .onConflictDoUpdate({
          target: schema.projects.id,
          set: { ...values, updatedAt: new Date() },
        }),
    );
  }
}

function mapProject(row: ProjectRow): Project {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    kind: row.kind,
    status: row.status,
    metadata: row.metadata,
    contactId: row.contactId,
    stageId: row.stageId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class DrizzlePipelineStageRepository implements PipelineStageRepository {
  constructor(private readonly db: Db) {}

  async listByOrganization(organizationId: string): Promise<PipelineStage[]> {
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(schema.pipelineStages)
        .orderBy(asc(schema.pipelineStages.position));
      return rows.map(mapStage);
    });
  }

  /** Alta o actualización de una etapa (no forma parte del puerto; lo usan seed y pruebas). */
  async save(stage: PipelineStage): Promise<void> {
    const values = {
      id: stage.id,
      organizationId: stage.organizationId,
      name: stage.name,
      position: stage.position,
      kind: stage.kind as StageRow["kind"],
    };
    await withTenant(this.db, stage.organizationId, (tx) =>
      tx
        .insert(schema.pipelineStages)
        .values(values)
        .onConflictDoUpdate({
          target: schema.pipelineStages.id,
          set: { name: values.name, position: values.position, kind: values.kind },
        }),
    );
  }
}

function mapStage(row: StageRow): PipelineStage {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    position: row.position,
    kind: row.kind,
  };
}

export class DrizzleSecretRepository implements SecretRepository {
  constructor(private readonly db: Db) {}

  /** Solo devuelve secretos activos (`revoked_at is null`). */
  async getByName(organizationId: string, name: string): Promise<Secret | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.secrets)
        .where(and(eq(schema.secrets.name, name), sql`${schema.secrets.revokedAt} is null`))
        .orderBy(desc(schema.secrets.createdAt))
        .limit(1);
      return row ? mapSecret(row) : null;
    });
  }

  async save(secret: Omit<Secret, "id" | "createdAt">): Promise<string> {
    return withTenant(this.db, secret.organizationId, async (tx) => {
      const [row] = await tx
        .insert(schema.secrets)
        .values({
          organizationId: secret.organizationId,
          name: secret.name,
          ownerType: "platform",
          ownerId: null,
          ciphertext: secret.ciphertext.toString("base64"),
          iv: secret.iv.toString("base64"),
          authTag: secret.authTag.toString("base64"),
          keyVersion: secret.keyVersion,
          fingerprint: secret.fingerprint,
        })
        .returning({ id: schema.secrets.id });
      if (!row) throw new Error("secrets: insert sin fila");
      return row.id;
    });
  }
}

function mapSecret(row: SecretRow): Secret {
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

// ---------------------------------------------------------------------------
// Recibos de entrega (webhook de estado)
// ---------------------------------------------------------------------------

export class DrizzleMessageReceiptRepository implements MessageReceiptRepository {
  constructor(private readonly db: Db) {}

  /**
   * Bloqueo de transacción por (organización, id de proveedor). Lo toman el webhook y el relay
   * dentro de su unidad de trabajo; se libera al confirmar o deshacer esa transacción.
   */
  async lockProviderMessageId(organizationId: string, providerMessageId: string): Promise<void> {
    const key = `${organizationId}:${providerMessageId}`;
    await withTenant(this.db, organizationId, (tx) =>
      tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`),
    );
  }

  /** Idempotente por (organización, id de proveedor, estado): un reenvío no duplica la fila. */
  async recordPending(organizationId: string, providerMessageId: string, receipt: PendingReceipt): Promise<void> {
    const p = schema.pendingReceipts;
    await withTenant(this.db, organizationId, (tx) =>
      tx
        .insert(p)
        .values({
          organizationId,
          providerMessageId,
          status: receipt.status,
          occurredAt: receipt.occurredAt,
          errorCode: receipt.errorCode,
        })
        .onConflictDoNothing({ target: [p.organizationId, p.providerMessageId, p.status] }),
    );
  }

  /** Borra y devuelve los recibos pendientes del id de proveedor, ordenados por occurredAt. */
  async takePending(organizationId: string, providerMessageId: string): Promise<PendingReceipt[]> {
    const p = schema.pendingReceipts;
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .delete(p)
        .where(and(eq(p.organizationId, organizationId), eq(p.providerMessageId, providerMessageId)))
        .returning();
      return rows
        .map((r) => ({ status: r.status as DeliveryReceipt, occurredAt: r.occurredAt, errorCode: r.errorCode }))
        .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    });
  }

  /** Mensaje cuyo id de proveedor coincide, dentro de la organización (RLS + filtro explícito). */
  async findByProviderMessageId(providerMessageId: string, organizationId: string): Promise<Message | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.messages)
        .where(and(
          eq(schema.messages.providerMessageId, providerMessageId),
          eq(schema.messages.organizationId, organizationId),
        ))
        .limit(1)
        .for("update");
      return row ? mapMessage(row) : null;
    });
  }

  /**
   * Escribe estado y marcas en el mensaje y deja la traza en `message_receipts`. Lo llama solo el
   * caso de uso con la transición ya validada por la máquina de estados.
   */
  async applyReceipt(
    id: string,
    organizationId: string,
    patch: { status: MessageStatus; deliveredAt: Date | null; readAt: Date | null; error: unknown | null },
  ): Promise<void> {
    await withTenant(this.db, organizationId, async (tx) => {
      const updated = await tx
        .update(schema.messages)
        .set({
          status: patch.status,
          deliveredAt: patch.deliveredAt,
          readAt: patch.readAt,
          error: patch.error,
        })
        .where(eq(schema.messages.id, id))
        .returning({ id: schema.messages.id });
      // Otra organización no ve el mensaje: no hay fila que trazar (RLS rechazaría el insert).
      if (updated.length === 0) return;
      await tx.insert(schema.messageReceipts).values({
        messageId: id,
        status: patch.status,
        providerTimestamp: null,
        raw: {},
        receivedAt: new Date(),
      });
    });
  }
}

// ---------------------------------------------------------------------------
// Cotizaciones
// ---------------------------------------------------------------------------

type QuoteRow = typeof schema.quotes.$inferSelect;

/** Forma persistida de una línea: los importes van como texto porque jsonb no admite bigint. */
interface StoredQuoteLine {
  catalogItemId: string;
  sku: string | null;
  name: string;
  unit: string | null;
  quantity: number;
  unitPriceMinor: string;
  currency: string;
  lineTotalMinor: string;
}

export class DrizzleQuoteRepository implements QuoteRepository {
  constructor(private readonly db: Db) {}

  async save(quote: Quote): Promise<void> {
    const values = {
      id: quote.id,
      organizationId: quote.organizationId,
      contactId: quote.contactId,
      projectId: quote.projectId,
      status: quote.status as QuoteRow["status"],
      currency: quote.currency,
      subtotalMinor: Number(quote.subtotalMinor),
      taxMinor: Number(quote.taxMinor),
      totalMinor: Number(quote.totalMinor),
      lines: quote.lines.map(toStoredLine),
      validUntil: quote.validUntil,
      createdByMembershipId: quote.createdByMembershipId,
    };
    await withTenant(this.db, quote.organizationId, (tx) =>
      tx
        .insert(schema.quotes)
        .values(values)
        .onConflictDoUpdate({
          target: schema.quotes.id,
          set: { ...values, updatedAt: new Date() },
        }),
    );
  }

  async findById(id: string, organizationId: string): Promise<Quote | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx.select().from(schema.quotes).where(eq(schema.quotes.id, id));
      return row ? mapQuote(row) : null;
    });
  }
}

function toStoredLine(line: QuoteLine): StoredQuoteLine {
  return {
    catalogItemId: line.catalogItemId,
    sku: line.sku,
    name: line.name,
    unit: line.unit,
    quantity: line.quantity,
    unitPriceMinor: line.unitPriceMinor.toString(),
    currency: line.currency,
    lineTotalMinor: line.lineTotalMinor.toString(),
  };
}

function mapQuote(row: QuoteRow): Quote {
  const stored = row.lines as unknown as StoredQuoteLine[];
  return {
    id: row.id,
    organizationId: row.organizationId,
    contactId: row.contactId,
    projectId: row.projectId,
    status: row.status,
    currency: row.currency,
    subtotalMinor: BigInt(row.subtotalMinor ?? 0),
    taxMinor: BigInt(row.taxMinor ?? 0),
    totalMinor: BigInt(row.totalMinor ?? 0),
    lines: stored.map((l) => ({
      catalogItemId: l.catalogItemId,
      sku: l.sku,
      name: l.name,
      unit: l.unit,
      quantity: l.quantity,
      unitPriceMinor: BigInt(l.unitPriceMinor),
      currency: l.currency,
      lineTotalMinor: BigInt(l.lineTotalMinor),
    })),
    validUntil: row.validUntil,
    createdByMembershipId: row.createdByMembershipId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Presupuesto de IA y deduplicación de ai.run
// ---------------------------------------------------------------------------

/** Consumo diario por organización (AiBudgetPort). Montos en micro-USD. */
export class DrizzleAiBudgetRepository implements AiBudgetPort {
  constructor(private readonly db: Db) {}

  async spentOn(organizationId: string, day: string): Promise<bigint> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select({ spent: schema.aiBudgetUsage.spentMicroUsd })
        .from(schema.aiBudgetUsage)
        .where(and(
          eq(schema.aiBudgetUsage.organizationId, organizationId),
          eq(schema.aiBudgetUsage.day, day),
        ));
      return BigInt(row?.spent ?? 0);
    });
  }

  /** Suma atómica: un `INSERT ... ON CONFLICT DO UPDATE` sin leer antes. */
  async record(organizationId: string, day: string, costMicroUsd: bigint): Promise<void> {
    const cost = Number(costMicroUsd);
    await withTenant(this.db, organizationId, (tx) =>
      tx
        .insert(schema.aiBudgetUsage)
        .values({ organizationId, day, spentMicroUsd: cost })
        .onConflictDoUpdate({
          target: [schema.aiBudgetUsage.organizationId, schema.aiBudgetUsage.day],
          set: {
            spentMicroUsd: sql`${schema.aiBudgetUsage.spentMicroUsd} + ${cost}`,
            updatedAt: new Date(),
          },
        }),
    );
  }
}

/**
 * Reserva de ejecuciones (AiRunDedupePort). La clave es el id del evento, único en la instancia,
 * y la tabla `ai_run_claims` no tiene organización: es de sistema y usa la conexión de servicio.
 */
export class DrizzleAiRunDedupe implements AiRunDedupePort {
  constructor(private readonly db: Db) {}

  async claim(key: string): Promise<boolean> {
    const rows = await this.db
      .insert(schema.aiRunClaims)
      .values({ eventKey: key })
      .onConflictDoNothing({ target: schema.aiRunClaims.eventKey })
      .returning({ key: schema.aiRunClaims.eventKey });
    return rows.length === 1;
  }

  async release(key: string): Promise<void> {
    await this.db.delete(schema.aiRunClaims).where(eq(schema.aiRunClaims.eventKey, key));
  }
}

// ---------------------------------------------------------------------------
// Composición
// ---------------------------------------------------------------------------

/** Conjunto de repositorios Drizzle, con la misma forma que `ApplicationPorts` de core. */
export interface DrizzleRepositories extends ReturnType<typeof createCrmRepositories> {
  conversations: DrizzleConversationRepository;
  messages: DrizzleMessageRepository;
  receipts: DrizzleMessageReceiptRepository;
  outbox: DrizzleOutboxRepository;
  inboundEvents: DrizzleInboundEventRepository;
  contacts: DrizzleContactRepository;
  contactIdentities: DrizzleContactIdentityRepository;
  aiRuns: DrizzleAiRunRepository;
  aiDrafts: DrizzleAiDraftRepository;
  aiBudget: DrizzleAiBudgetRepository;
  aiRunDedupe: DrizzleAiRunDedupe;
  catalog: DrizzleCatalogRepository;
  projects: DrizzleProjectRepository;
  pipelineStages: DrizzlePipelineStageRepository;
  secrets: DrizzleSecretRepository;
  quotes: DrizzleQuoteRepository;
}

export function createRepositories(db: Db, ids?: IdGenerator): DrizzleRepositories {
  return {
    conversations: new DrizzleConversationRepository(db),
    messages: new DrizzleMessageRepository(db),
    receipts: new DrizzleMessageReceiptRepository(db),
    outbox: new DrizzleOutboxRepository(db),
    inboundEvents: new DrizzleInboundEventRepository(db),
    contacts: new DrizzleContactRepository(db),
    contactIdentities: new DrizzleContactIdentityRepository(db, ids),
    aiRuns: new DrizzleAiRunRepository(db),
    aiDrafts: new DrizzleAiDraftRepository(db),
    aiBudget: new DrizzleAiBudgetRepository(db),
    aiRunDedupe: new DrizzleAiRunDedupe(db),
    catalog: new DrizzleCatalogRepository(db),
    projects: new DrizzleProjectRepository(db),
    pipelineStages: new DrizzlePipelineStageRepository(db),
    secrets: new DrizzleSecretRepository(db),
    quotes: new DrizzleQuoteRepository(db),
    ...createCrmRepositories(db),
  };
}
