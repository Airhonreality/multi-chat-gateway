import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { HistoryMessagePatch, HistoryMessageRepository, Message } from "@agency/core";
import { type Db, type Tx, withTenant } from "./connection";
import { mapMessage } from "./repositories";
import { recalcularUltimoMensaje as recalcularUltimosMensajes } from "./ultimo-mensaje";
import * as schema from "./schema";

/**
 * Adaptador de `HistoryMessageRepository` (core) sobre un handle de transacción de Drizzle. Lo usa
 * `toTxRepos` dentro de `uow.run`: así el caso de uso `ingestHistoryEvent` escribe en la misma
 * transacción que el resto de la ingesta (plan §3.3).
 */
export class TxHistoryMessages implements HistoryMessageRepository {
  constructor(private readonly db: Db) {}

  async findInOrganizationByProviderMessageId(organizationId: string, providerMessageId: string): Promise<Message | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.organizationId, organizationId),
            eq(schema.messages.providerMessageId, providerMessageId),
          ),
        )
        .limit(1);
      return row ? mapMessage(row) : null;
    });
  }

  async findByProviderMessageId(
    conversationId: string,
    organizationId: string,
    providerMessageId: string,
  ): Promise<Message | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.conversationId, conversationId),
            eq(schema.messages.organizationId, organizationId),
            eq(schema.messages.providerMessageId, providerMessageId),
          ),
        )
        .limit(1);
      return row ? mapMessage(row) : null;
    });
  }

  async patch(id: string, organizationId: string, patch: HistoryMessagePatch): Promise<void> {
    const set: Partial<typeof schema.messages.$inferInsert> = {};
    if (patch.contentType !== undefined) set.contentType = patch.contentType as typeof schema.messages.$inferInsert.contentType;
    if (patch.body !== undefined) set.body = patch.body;
    if (patch.content !== undefined) set.content = patch.content as Record<string, unknown>;
    if (patch.editedAt !== undefined) set.editedAt = patch.editedAt;
    if (patch.deletedAt !== undefined) set.deletedAt = patch.deletedAt;
    if (Object.keys(set).length === 0) return;
    await withTenant(this.db, organizationId, async (tx) => {
      await tx
        .update(schema.messages)
        .set(set)
        .where(and(eq(schema.messages.id, id), eq(schema.messages.organizationId, organizationId)));
    });
  }

  /**
   * Cola del chat desde un instante de orden (occurredAt o createdAt >= instante), con su seq. La ingesta la usa para
   * colocar un mensaje antiguo sin leer todo el chat (ver colocarEnOrden en core).
   */
  async listFromInstant(
    conversationId: string,
    organizationId: string,
    instante: Date,
  ): Promise<Array<Pick<Message, "id" | "seq" | "occurredAt" | "createdAt" | "providerMessageId">>> {
    return withTenant(this.db, organizationId, async (tx) => {
      const m = schema.messages;
      const instanteDeOrden = sql`coalesce(${m.occurredAt}, ${m.createdAt})`;
      const rows = await tx
        .select({
          id: m.id,
          seq: m.seq,
          occurredAt: m.occurredAt,
          createdAt: m.createdAt,
          providerMessageId: m.providerMessageId,
        })
        .from(m)
        .where(
          and(
            eq(m.conversationId, conversationId),
            eq(m.organizationId, organizationId),
            sql`${instanteDeOrden} >= ${instante.toISOString()}::timestamptz`,
          ),
        );
      return rows;
    });
  }

  /**
   * Etapa (g) de un chat (§3.7): la misma entrada que la pasada completa, acotada a esa conversación. Usa la
   * transacción de `this.db` (withTenant la reutiliza), así que va con el orden en un único commit.
   */
  async recalcularUltimoMensaje(conversationId: string, organizationId: string): Promise<void> {
    await recalcularUltimosMensajes(this.db, organizationId, [conversationId]);
  }

  /**
   * Fija `occurred_at` de mensajes de la conversación (H2). Solo esa columna, acotada a la conversación y a la
   * organización: un id ajeno no se toca.
   */
  async fijarOccurredAt(
    conversationId: string,
    organizationId: string,
    asignaciones: ReadonlyArray<{ id: string; occurredAt: Date }>,
  ): Promise<void> {
    if (asignaciones.length === 0) return;
    await withTenant(this.db, organizationId, async (tx) => {
      for (const a of asignaciones) {
        await tx
          .update(schema.messages)
          .set({ occurredAt: a.occurredAt })
          .where(and(
            eq(schema.messages.id, a.id),
            eq(schema.messages.conversationId, conversationId),
            eq(schema.messages.organizationId, organizationId),
          ));
      }
    });
  }

  /**
   * Claves de orden de todos los mensajes del chat, por seq (id, seq, occurredAt, createdAt, providerMessageId). Sin el
   * contenido: el cierre de lote (reorderConversationHistory) solo necesita estas columnas. Leer las filas completas
   * materializaba el JSON de cada mensaje en cada lote y en cada chat tocado.
   */
  async listOrderKeys(
    conversationId: string,
    organizationId: string,
  ): Promise<Array<Pick<Message, "id" | "seq" | "occurredAt" | "createdAt" | "providerMessageId">>> {
    return withTenant(this.db, organizationId, async (tx) => {
      const m = schema.messages;
      return tx
        .select({
          id: m.id,
          seq: m.seq,
          occurredAt: m.occurredAt,
          createdAt: m.createdAt,
          providerMessageId: m.providerMessageId,
        })
        .from(m)
        .where(and(eq(m.conversationId, conversationId), eq(m.organizationId, organizationId)))
        .orderBy(asc(m.seq));
    });
  }

  /**
   * Reasigna `seq` sin violar `unique(conversation_id, seq)`: primero valores negativos temporales
   * (únicos y libres), después los definitivos. Dentro de la transacción del llamador.
   */
  async assignSeqs(
    conversationId: string,
    organizationId: string,
    assignments: Array<{ id: string; seq: number }>,
  ): Promise<void> {
    if (assignments.length === 0) return;
    await withTenant(this.db, organizationId, async (tx) => {
      const ids = assignments.map((a) => a.id);
      const owned = await tx
        .select({ id: schema.messages.id })
        .from(schema.messages)
        .where(
          and(
            inArray(schema.messages.id, ids),
            eq(schema.messages.conversationId, conversationId),
            eq(schema.messages.organizationId, organizationId),
          ),
        );
      if (owned.length !== ids.length) {
        throw new Error("assignSeqs: algún mensaje no pertenece a la conversación o a la organización");
      }
      // En bloque, no una sentencia por mensaje: con 2 sentencias por fila, un mensaje antiguo que llega delante de un
      // chat de N mensajes costaba ~2N consultas (y en PGlite cada consulta reserva un búfer de respuesta).
      for (let desde = 0; desde < assignments.length; desde += ASSIGN_SEQS_TROZO) {
        const trozo = assignments.slice(desde, desde + ASSIGN_SEQS_TROZO);
        const temporales = trozo.map((a, i) => ({ id: a.id, seq: -(desde + i + 1) }));
        await actualizarSeqs(tx, conversationId, organizationId, temporales);
      }
      for (let desde = 0; desde < assignments.length; desde += ASSIGN_SEQS_TROZO) {
        await actualizarSeqs(tx, conversationId, organizationId, assignments.slice(desde, desde + ASSIGN_SEQS_TROZO));
      }
    });
  }
}

/** Filas por sentencia de reasignación de seq (dos parámetros por fila, bajo el límite de parámetros de Postgres). */
const ASSIGN_SEQS_TROZO = 1000;

/** Una sentencia UPDATE ... FROM (VALUES ...) para un trozo: fija `seq` de esas filas dentro de chat y organización. */
async function actualizarSeqs(
  tx: Tx,
  conversationId: string,
  organizationId: string,
  filas: ReadonlyArray<{ id: string; seq: number }>,
): Promise<void> {
  const valores = sql.join(
    filas.map((f) => sql`(${f.id}::uuid, ${f.seq}::integer)`),
    sql`, `,
  );
  await tx.execute(sql`
    update ${schema.messages} as m
       set seq = v.seq
      from (values ${valores}) as v(id, seq)
     where m.id = v.id
       and m.conversation_id = ${conversationId}::uuid
       and m.organization_id = ${organizationId}::uuid
  `);
}
