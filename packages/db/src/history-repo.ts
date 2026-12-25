import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { type Clock, type IdGenerator, phoneJidOfE164 } from "@agency/core";
import { type Db, type Tx, withTenant } from "./connection";
import * as schema from "./schema";
import { asignacionesNombre, nombreCandidato } from "./nombre-whatsapp";
import { claveOrdenConversacion } from "./repositories";
import { sqlSiEnRango } from "./ultimo-mensaje";

/*
 * Repositorio de historial (docs/08-plan-historial-completo.md, §3.3, §3.4, §13.3).
 *
 * Todas las operaciones van dentro de withTenant: RLS aplica igual en PGlite y en Postgres/Neon.
 * El SQL es el de Drizzle estándar (sin extensiones de un solo driver), para que la misma suite
 * pase en ambos (ver test/history-repo.pg.test.ts).
 *
 * Reglas:
 * - Deduplicación por (canal, providerMessageId). Un historial repetido no crea filas nuevas.
 * - Los mensajes de historial no mueven la bandeja: no tocan unread_count ni automode. Solo
 *   avanzan last_seq y, si el mensaje es más reciente que el último, last_message_at.
 * - `seq` durante la carga = last_seq + 1 (atómico, bajo bloqueo de la conversación). Al terminar
 *   la carga, reassignSequence() reconstruye el orden cronológico de toda la conversación.
 * - Ediciones y eliminaciones actualizan el mensaje existente; nunca crean uno nuevo.
 */

export type HistoryContentType = "text" | "media" | "location" | "contact" | "poll" | "system" | "unsupported";
export type HistoryImportStateValue = (typeof schema.historyImportStateEnum.enumValues)[number];
export type MediaObjectStatus = (typeof schema.mediaObjectStatusEnum.enumValues)[number];

/** Mensaje de historial ya normalizado por el núcleo. `content` es el HistoryContent (jsonb). */
export interface HistoryMessageInput {
  organizationId: string;
  channelId: string;
  conversationId: string;
  providerMessageId: string;
  direction: "inbound" | "outbound";
  /** "contact" para entrantes; "human" para salientes enviados desde el teléfono u otro dispositivo. */
  authorType: "contact" | "human";
  contentType: HistoryContentType;
  body: string | null;
  content: Record<string, unknown>;
  occurredAt: Date;
  quotedProviderMessageId: string | null;
  senderJid: string | null;
  senderDisplayName: string | null;
}

export interface UpsertHistoryMessageResult {
  id: string;
  seq: number;
  /** false si ya existía (deduplicado): no se modificó nada. */
  inserted: boolean;
}

/** Conversación de un chat de WhatsApp. `identityId` lo calcula el núcleo (channelIdentityId). */
export interface HistoryChatInput {
  organizationId: string;
  channelId: string;
  identityId: string;
  contactId: string | null;
  chatJid: string;
  chatKind: "individual" | "group";
  chatDisplayName: string | null;
  /** Rango (DP2) y marca del nombre de chat (unidad 2b). Sin ellos, el nombre cuenta como 0. */
  chatDisplayNameRango?: number | null;
  chatDisplayNameMarca?: number | null;
}

/** Edición o eliminación de un mensaje ya existente, identificado por su id de WhatsApp. */
export type MessageEditDelete =
  | { kind: "edit"; editedAt: Date; contentType: HistoryContentType; body: string | null; content: Record<string, unknown> }
  | { kind: "delete"; deletedAt: Date };

/**
 * applied: se aplicó. ignored: ya estaba aplicada una versión igual o más reciente, o el mensaje
 * está eliminado. not_found: aún no se ha importado el mensaje (el núcleo decide si reintenta).
 */
export type EditDeleteResult = "applied" | "ignored" | "not_found";

export interface MediaObjectInput {
  organizationId: string;
  objectKey: string;
  sha256: string;
  mimeType: string;
  fileSize: number;
  status?: MediaObjectStatus;
  uploadId?: string | null;
}

export type MediaObjectRow = typeof schema.mediaObjects.$inferSelect;
export type ConversationHistoryRow = typeof schema.conversations.$inferSelect;

/**
 * Contadores que la base puede dar. `queuePending`, `queueDead` y el estado global los
 * mantiene la cola del gateway (SQLite local, docs/08 §3.1): no se duplican aquí.
 */
export interface HistoryCounters {
  messagesImported: number;
  mediaUploaded: number;
  mediaUnavailable: number;
  chatsTotal: number;
  chatsComplete: number;
}

export interface MessageLocator {
  id: string;
  conversationId: string;
  seq: number;
  origin: "history" | "realtime";
  editedAt: Date | null;
  deletedAt: Date | null;
}

export interface HistoryVerifyInput {
  chatJid: string;
  oldestProviderId: string | null;
  newestProviderId: string | null;
}

export interface HistoryVerifyOutput {
  chatJid: string;
  conversationFound: boolean;
  messageCount: number;
  oldestFound: boolean;
  newestFound: boolean;
}

/** Ancla inferior de un chat (D115): último mensaje con id de WhatsApp. `occurredAt` sin serializar (Date). */
export interface HistoryAnchorRow {
  chatKey: string;
  providerMessageId: string;
  occurredAt: Date;
}

/** Ancla superior de una ventana por conversación (ver listWindowAnchorsForGateway). */
export interface HistoryWindowAnchorRow {
  chatKey: string;
  providerMessageId: string;
  occurredAt: Date;
  /** Mensaje saliente (direction = outbound). */
  fromMe: boolean;
  /** Remitente del mensaje entrante (sender_jid), o null. */
  senderJid: string | null;
}

/** Conversión segura de bigint (mode number) a número para seq y contadores. */
function num(value: unknown): number {
  return Number(value ?? 0);
}

/**
 * Reloj e ids del repositorio. Sin valor: el reloj del sistema y UUID aleatorios (comportamiento de producción).
 * Un replay los inyecta para que dos ejecuciones den la misma base.
 */
export interface HistoryRepoOptions {
  clock?: Clock;
  ids?: IdGenerator;
}

export class DrizzleHistoryRepository {
  private readonly clock: Clock;
  private readonly ids: IdGenerator;

  constructor(
    private readonly db: Db,
    opciones: HistoryRepoOptions = {},
  ) {
    this.clock = opciones.clock ?? { now: () => new Date() };
    this.ids = opciones.ids ?? { next: () => randomUUID() };
  }

  /** Mensaje por id de WhatsApp dentro del canal. Null si aún no se ha importado. */
  async findMessageByProviderId(
    organizationId: string,
    channelId: string,
    providerMessageId: string,
  ): Promise<MessageLocator | null> {
    return withTenant(this.db, organizationId, (tx) => findMessageTx(tx, channelId, providerMessageId));
  }

  /**
   * Crea o recupera la conversación de un chat (por canal + identidad, o por JID del chat).
   * Actualiza el nombre y el tipo de chat si cambian. No toca automode ni la bandeja.
   */
  async ensureConversation(input: HistoryChatInput): Promise<{ id: string; created: boolean }> {
    const nombre = nombreCandidato(input.chatDisplayName, input.chatDisplayNameRango, input.chatDisplayNameMarca);
    const sustitucion =
      nombre === null
        ? null
        : asignacionesNombre(nombre, {
            texto: schema.conversations.chatDisplayName,
            rango: schema.conversations.chatDisplayNameRango,
            marca: schema.conversations.chatDisplayNameMarca,
          });
    return withTenant(this.db, input.organizationId, async (tx) => {
      const inserted = await tx
        .insert(schema.conversations)
        .values({
          organizationId: input.organizationId,
          channelId: input.channelId,
          identityId: input.identityId,
          contactId: input.contactId,
          chatJid: input.chatJid,
          chatKind: input.chatKind,
          chatDisplayName: nombre?.texto ?? null,
          chatDisplayNameRango: nombre?.rango ?? null,
          chatDisplayNameMarca: nombre?.marca ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: schema.conversations.id });

      let id = inserted[0]?.id;
      if (!id) {
        const [row] = await tx
          .select({ id: schema.conversations.id })
          .from(schema.conversations)
          .where(
            and(
              eq(schema.conversations.channelId, input.channelId),
              sql`(${schema.conversations.identityId} = ${input.identityId} or ${schema.conversations.chatJid} = ${input.chatJid})`,
            ),
          );
        if (!row) throw new Error("ensureConversation: conflicto sin fila existente");
        id = row.id;
        await tx
          .update(schema.conversations)
          .set({
            chatJid: input.chatJid,
            chatKind: input.chatKind,
            ...(sustitucion === null
              ? {}
              : {
                  chatDisplayName: sustitucion.texto,
                  chatDisplayNameRango: sustitucion.rango,
                  chatDisplayNameMarca: sustitucion.marca,
                }),
          })
          .where(eq(schema.conversations.id, id));
      }
      return { id, created: inserted.length > 0 };
    });
  }

  /**
   * Inserta un mensaje de historial de forma idempotente. Si ya existe (mismo canal y id de
   * WhatsApp), no cambia nada y devuelve la fila existente. Bloquea la conversación para que el
   * seq y la comprobación de duplicados sean consistentes frente a tiempo real.
   */
  async upsertHistoryMessage(input: HistoryMessageInput): Promise<UpsertHistoryMessageResult> {
    return withTenant(this.db, input.organizationId, async (tx) => {
      const existing = await findMessageTx(tx, input.channelId, input.providerMessageId);
      if (existing) return { id: existing.id, seq: existing.seq, inserted: false };

      // Bloqueo de la conversación: serializa escrituras de historial y tiempo real.
      const [locked] = await tx
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(eq(schema.conversations.id, input.conversationId))
        .for("update");
      if (!locked) throw new Error("upsertHistoryMessage: conversación inexistente");

      // Incremento atómico. No se toca `version`, para no invalidar borradores de IA con CAS.
      const [advanced] = await tx
        .update(schema.conversations)
        .set({
          lastSeq: sql`${schema.conversations.lastSeq} + 1`,
          // Solo una marca en rango avanza la hora (D69): una de 1970 o fuera de rango no entra.
          // Un aviso de sistema (H1, D156) va a la línea de tiempo pero no cuenta como último mensaje.
          ...(input.contentType === "system"
            ? {}
            : {
                lastMessageAt: sql`greatest(${schema.conversations.lastMessageAt}, ${sqlSiEnRango(sql`${input.occurredAt.toISOString()}::timestamptz`)})`,
              }),
        })
        .where(eq(schema.conversations.id, input.conversationId))
        .returning({ lastSeq: schema.conversations.lastSeq });
      const seq = num(advanced?.lastSeq);

      const id = this.ids.next();
      const rows = await tx
        .insert(schema.messages)
        .values({
          id,
          organizationId: input.organizationId,
          conversationId: input.conversationId,
          channelId: input.channelId,
          seq,
          direction: input.direction,
          authorType: input.authorType,
          contentType: input.contentType,
          body: input.body,
          content: input.content,
          status: input.direction === "inbound" ? "received" : "sent",
          providerMessageId: input.providerMessageId,
          clientRef: input.providerMessageId,
          occurredAt: input.occurredAt,
          quotedProviderMessageId: input.quotedProviderMessageId,
          origin: "history",
          senderJid: input.senderJid,
          senderDisplayName: input.senderDisplayName,
        })
        .onConflictDoNothing({
          target: [schema.messages.channelId, schema.messages.providerMessageId],
          where: sql`provider_message_id is not null`,
        })
        .returning({ id: schema.messages.id });

      if (rows.length === 0) {
        // No debería ocurrir bajo el bloqueo; si ocurre, la fila que ganó es la válida.
        const winner = await findMessageTx(tx, input.channelId, input.providerMessageId);
        if (!winner) throw new Error("upsertHistoryMessage: conflicto sin fila existente");
        return { id: winner.id, seq: winner.seq, inserted: false };
      }
      return { id: rows[0]!.id, seq, inserted: true };
    });
  }

  /**
   * Aplica una edición o eliminación al mensaje existente. Una edición anterior o igual a la
   * aplicada se ignora, así que llegadas desordenadas no revierten cambios. Eliminar vacía el
   * cuerpo y el contenido (el mensaje se muestra como eliminado).
   */
  async updateMessageEditDelete(
    organizationId: string,
    channelId: string,
    providerMessageId: string,
    change: MessageEditDelete,
  ): Promise<EditDeleteResult> {
    return withTenant(this.db, organizationId, async (tx) => {
      const target = await findMessageTx(tx, channelId, providerMessageId);
      if (!target) return "not_found";
      if (target.deletedAt) return "ignored";

      if (change.kind === "delete") {
        await tx
          .update(schema.messages)
          .set({ deletedAt: change.deletedAt, body: null, content: {} })
          .where(eq(schema.messages.id, target.id));
        return "applied";
      }

      if (target.editedAt && target.editedAt.getTime() >= change.editedAt.getTime()) return "ignored";
      await tx
        .update(schema.messages)
        .set({
          editedAt: change.editedAt,
          contentType: change.contentType,
          body: change.body,
          content: change.content,
        })
        .where(eq(schema.messages.id, target.id));
      return "applied";
    });
  }

  /** Objeto de medio por hash dentro de la organización (deduplicación). */
  async findMediaObject(organizationId: string, sha256: string): Promise<MediaObjectRow | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.mediaObjects)
        .where(eq(schema.mediaObjects.sha256, sha256));
      return row ?? null;
    });
  }

  /**
   * Registra un objeto. Idempotente por (organización, sha256) y por object_key: si ya existe,
   * devuelve la fila existente sin cambiarla. `created` indica si esta llamada la insertó.
   */
  async saveMediaObject(input: MediaObjectInput): Promise<{ row: MediaObjectRow; created: boolean }> {
    return withTenant(this.db, input.organizationId, async (tx) => {
      const inserted = await tx
        .insert(schema.mediaObjects)
        .values({
          organizationId: input.organizationId,
          objectKey: input.objectKey,
          sha256: input.sha256,
          mimeType: input.mimeType,
          fileSize: input.fileSize,
          status: input.status ?? "uploading",
          uploadId: input.uploadId ?? null,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted[0]) return { row: inserted[0], created: true };

      const [row] = await tx
        .select()
        .from(schema.mediaObjects)
        .where(eq(schema.mediaObjects.objectKey, input.objectKey));
      if (!row) throw new Error("saveMediaObject: conflicto sin fila existente");
      return { row, created: false };
    });
  }

  /** Cambia el estado de un objeto (uploading -> stored, missing, deleted). Devuelve false si no existe. */
  async updateMediaObjectStatus(
    organizationId: string,
    objectKey: string,
    status: MediaObjectStatus,
    uploadId?: string | null,
  ): Promise<boolean> {
    return withTenant(this.db, organizationId, async (tx) => {
      const patch: Partial<typeof schema.mediaObjects.$inferInsert> = { status, updatedAt: this.clock.now() };
      if (uploadId !== undefined) patch.uploadId = uploadId;
      const rows = await tx
        .update(schema.mediaObjects)
        .set(patch)
        .where(eq(schema.mediaObjects.objectKey, objectKey))
        .returning({ id: schema.mediaObjects.id });
      return rows.length > 0;
    });
  }

  /**
   * Reasigna seq en toda la conversación en orden cronológico: occurred_at (o created_at si no
   * hay), luego provider_message_id como desempate, y por último created_at e id. Se hace en dos
   * pasos (negar y luego asignar) para no violar la unicidad (conversation_id, seq) a mitad.
   * Ejecutar al terminar la carga; si hay carga en curso, el orden final sigue siendo cronológico
   * porque se bloquea la conversación durante toda la transacción.
   */
  async reassignSequence(organizationId: string, conversationId: string): Promise<{ messages: number; lastSeq: number }> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [locked] = await tx
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(eq(schema.conversations.id, conversationId))
        .for("update");
      if (!locked) throw new Error("reassignSequence: conversación inexistente");

      await tx.execute(sql`
        update messages set seq = -seq where conversation_id = ${conversationId}`);
      await tx.execute(sql`
        update messages m set seq = r.rn
          from (
            select id, row_number() over (
              order by coalesce(occurred_at, created_at), provider_message_id nulls last, created_at, id
            ) as rn
            from messages where conversation_id = ${conversationId}
          ) r
         where m.id = r.id`);

      const [totals] = await tx
        .select({ total: count() })
        .from(schema.messages)
        .where(eq(schema.messages.conversationId, conversationId));
      const lastSeq = num(totals?.total);
      await tx
        .update(schema.conversations)
        .set({ lastSeq })
        .where(eq(schema.conversations.id, conversationId));
      return { messages: lastSeq, lastSeq };
    });
  }

  /**
   * Comprobación de solo lectura para la reconciliación del gateway (cola ↔ base). Por chat: si existe
   * la conversación, cuántos mensajes tiene (de cualquier origen) y si están presentes sus dos anclas
   * (el mensaje más antiguo y el más reciente que el gateway dio por importados).
   */
  async verifyChatsForGateway(
    organizationId: string,
    channelId: string,
    chats: HistoryVerifyInput[],
  ): Promise<HistoryVerifyOutput[]> {
    return withTenant(this.db, organizationId, async (tx) => {
      const out: HistoryVerifyOutput[] = [];
      for (const chat of chats) {
        const conversation = await conversacionDelChatTx(tx, channelId, chat.chatJid);
        let messageCount = 0;
        if (conversation) {
          const [total] = await tx
            .select({ n: count() })
            .from(schema.messages)
            .where(eq(schema.messages.conversationId, conversation.id));
          messageCount = num(total?.n);
        }
        const anchors = [chat.oldestProviderId, chat.newestProviderId].filter((id): id is string => id !== null);
        const found = new Set<string>();
        if (conversation && anchors.length > 0) {
          const rows = await tx
            .select({ providerMessageId: schema.messages.providerMessageId })
            .from(schema.messages)
            .where(
              and(
                eq(schema.messages.conversationId, conversation.id),
                inArray(schema.messages.providerMessageId, anchors),
              ),
            );
          for (const row of rows) if (row.providerMessageId !== null) found.add(row.providerMessageId);
        }
        out.push({
          chatJid: chat.chatJid,
          conversationFound: conversation !== undefined,
          messageCount,
          oldestFound: chat.oldestProviderId !== null && found.has(chat.oldestProviderId),
          newestFound: chat.newestProviderId !== null && found.has(chat.newestProviderId),
        });
      }
      return out;
    });
  }

  /**
   * Ancla inferior por chat para la resincronización del gateway tras un apagón (D115). Por cada conversación del canal
   * con chat_jid, devuelve el último mensaje con providerMessageId no nulo: orden (occurred_at DESC, providerMessageId DESC).
   * Un mensaje sin occurred_at no puede ser ancla (el contrato exige la fecha): se excluye en SQL. Solo SELECT: no escribe nada.
   */
  async listLastAnchorsForGateway(organizationId: string, channelId: string): Promise<HistoryAnchorRow[]> {
    return withTenant(this.db, organizationId, async (tx) => {
      const filas = await tx
        .selectDistinctOn([schema.messages.conversationId], {
          chatKey: schema.conversations.chatJid,
          providerMessageId: schema.messages.providerMessageId,
          occurredAt: schema.messages.occurredAt,
        })
        .from(schema.messages)
        .innerJoin(schema.conversations, eq(schema.messages.conversationId, schema.conversations.id))
        .where(
          and(
            eq(schema.conversations.organizationId, organizationId),
            eq(schema.conversations.channelId, channelId),
            isNotNull(schema.conversations.chatJid),
            isNotNull(schema.messages.providerMessageId),
            isNotNull(schema.messages.occurredAt),
          ),
        )
        .orderBy(schema.messages.conversationId, desc(schema.messages.occurredAt), desc(schema.messages.providerMessageId));
      const out: HistoryAnchorRow[] = [];
      for (const fila of filas) {
        // Los filtros de la consulta garantizan los tres valores; el control solo estrecha los tipos.
        if (fila.chatKey === null || fila.providerMessageId === null || fila.occurredAt === null) continue;
        out.push({ chatKey: fila.chatKey, providerMessageId: fila.providerMessageId, occurredAt: fila.occurredAt });
      }
      return out;
    });
  }

  /**
   * Ancla superior por conversación para una recuperación de ventana (disparador manual): por cada conversación del canal
   * con chat_jid, el mensaje más antiguo con providerMessageId no nulo y hora igual o posterior a `desde`. Orden:
   * (occurred_at ASC, providerMessageId ASC). Conversaciones sin mensajes desde `desde` no aparecen. Solo SELECT.
   */
  async listWindowAnchorsForGateway(organizationId: string, channelId: string, desde: Date): Promise<HistoryWindowAnchorRow[]> {
    return withTenant(this.db, organizationId, async (tx) => {
      const filas = await tx
        .selectDistinctOn([schema.messages.conversationId], {
          chatKey: schema.conversations.chatJid,
          providerMessageId: schema.messages.providerMessageId,
          occurredAt: schema.messages.occurredAt,
          direction: schema.messages.direction,
          senderJid: schema.messages.senderJid,
        })
        .from(schema.messages)
        .innerJoin(schema.conversations, eq(schema.messages.conversationId, schema.conversations.id))
        .where(
          and(
            eq(schema.conversations.organizationId, organizationId),
            eq(schema.conversations.channelId, channelId),
            isNotNull(schema.conversations.chatJid),
            isNotNull(schema.messages.providerMessageId),
            isNotNull(schema.messages.occurredAt),
            gte(schema.messages.occurredAt, desde),
          ),
        )
        .orderBy(schema.messages.conversationId, asc(schema.messages.occurredAt), asc(schema.messages.providerMessageId));
      const out: HistoryWindowAnchorRow[] = [];
      for (const fila of filas) {
        // Los filtros de la consulta garantizan los valores obligatorios; el control solo estrecha los tipos.
        if (fila.chatKey === null || fila.providerMessageId === null || fila.occurredAt === null) continue;
        out.push({
          chatKey: fila.chatKey,
          providerMessageId: fila.providerMessageId,
          occurredAt: fila.occurredAt,
          fromMe: fila.direction === "outbound",
          senderJid: fila.senderJid,
        });
      }
      return out;
    });
  }

  /** Conversaciones de historial de un canal, para la vista de progreso. */
  async listHistoryConversations(organizationId: string, channelId: string): Promise<ConversationHistoryRow[]> {
    return withTenant(this.db, organizationId, (tx) =>
      tx
        .select()
        .from(schema.conversations)
        .where(and(eq(schema.conversations.channelId, channelId), isNotNull(schema.conversations.chatJid)))
        .orderBy(desc(claveOrdenConversacion), desc(schema.conversations.id)),
    );
  }

  /** Contadores de progreso que sí se derivan de la base (ver HistoryCounters). */
  async historyCounters(organizationId: string, channelId: string): Promise<HistoryCounters> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [imported] = await tx
        .select({ n: count() })
        .from(schema.messages)
        .where(and(eq(schema.messages.channelId, channelId), eq(schema.messages.origin, "history")));
      const [chats] = await tx
        .select({
          total: count(),
          complete: sql<number>`count(*) filter (where ${schema.conversations.historyState} = 'complete')`,
        })
        .from(schema.conversations)
        .where(and(eq(schema.conversations.channelId, channelId), isNotNull(schema.conversations.chatJid)));
      const [media] = await tx
        .select({
          uploaded: sql<number>`count(*) filter (where ${schema.mediaObjects.status} = 'stored')`,
          unavailable: sql<number>`count(*) filter (where ${schema.mediaObjects.status} = 'missing')`,
        })
        .from(schema.mediaObjects)
        .where(eq(schema.mediaObjects.organizationId, organizationId));
      return {
        messagesImported: num(imported?.n),
        chatsTotal: num(chats?.total),
        chatsComplete: num(chats?.complete),
        mediaUploaded: num(media?.uploaded),
        mediaUnavailable: num(media?.unavailable),
      };
    });
  }
}

/**
 * Conversación de un chat del gateway, con el mismo enrutado que la ingesta. Un @lid con alias guardado
 * (contact_identities) va a la conversación del número de su contacto; si esa no existe, a la del propio
 * @lid (mensajes anteriores al alias). Sin alias ni conversación, undefined.
 */
async function conversacionDelChatTx(tx: Tx, channelId: string, chatJid: string): Promise<{ id: string } | undefined> {
  const candidatos = [chatJid];
  if (chatJid.endsWith("@lid")) {
    const [alias] = await tx
      .select({ contactId: schema.contactIdentities.contactId })
      .from(schema.contactIdentities)
      .where(and(eq(schema.contactIdentities.channelId, channelId), eq(schema.contactIdentities.externalId, chatJid)));
    if (alias) {
      const [contacto] = await tx
        .select({ phoneE164: schema.contacts.phoneE164 })
        .from(schema.contacts)
        .where(eq(schema.contacts.id, alias.contactId));
      const jidDelNumero = phoneJidOfE164(contacto?.phoneE164);
      if (jidDelNumero) candidatos.unshift(jidDelNumero);
    }
  }
  for (const jid of candidatos) {
    const [fila] = await tx
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(and(eq(schema.conversations.channelId, channelId), eq(schema.conversations.chatJid, jid)));
    if (fila) return fila;
  }
  return undefined;
}

/** Búsqueda por id de WhatsApp dentro de una transacción ya abierta con contexto de tenant. */
async function findMessageTx(tx: Tx, channelId: string, providerMessageId: string): Promise<MessageLocator | null> {
  const [row] = await tx
    .select({
      id: schema.messages.id,
      conversationId: schema.messages.conversationId,
      seq: schema.messages.seq,
      origin: schema.messages.origin,
      editedAt: schema.messages.editedAt,
      deletedAt: schema.messages.deletedAt,
    })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.channelId, channelId),
        eq(schema.messages.providerMessageId, providerMessageId),
      ),
    );
  if (!row) return null;
  return {
    id: row.id,
    conversationId: row.conversationId,
    seq: num(row.seq),
    origin: row.origin,
    editedAt: row.editedAt,
    deletedAt: row.deletedAt,
  };
}

export function createHistoryRepository(db: Db, opciones: HistoryRepoOptions = {}): DrizzleHistoryRepository {
  return new DrizzleHistoryRepository(db, opciones);
}
