import { and, eq, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import { type Db, withTenant } from "./connection";
import * as schema from "./schema";

/*
 * Hora del último mensaje de cada conversación (D8, C8) y rango de marcas válidas (D69).
 *
 * Una fecha cuenta como hora de mensaje solo si cae en el rango fijo que usa el gateway para las marcas de WhatsApp
 * (apps/gateway-baileys/src/message-time.ts): desde 1.000.000.000 s (2001-09-09T01:46:40Z) hasta 4.102.444.800 s
 * (2100-01-01T00:00:00Z, exclusiva). Quedan fuera 1970 y las horas fuera de rango; nunca se sustituyen por otra fecha.
 *
 * No cuentan los mensajes de reserva, que reservan un seq antes de salir a la red: draft, queued, sending y canceled
 * (domain.ts, messageCanTransition). Un envío fallido o de resultado desconocido sí cuenta: ya salió de la cola.
 * Tampoco cuentan los avisos de sistema (content_type 'system', H1): son líneas de la historia, no actividad del chat.
 */

/** 1.000.000.000 s: 2001-09-09T01:46:40Z. */
export const MARCA_MIN = new Date(1_000_000_000 * 1000);
/** 4.102.444.800 s: 2100-01-01T00:00:00Z, exclusiva. */
export const MARCA_MAX_EXCLUSIVA = new Date(4_102_444_800 * 1000);

type EstadoMensaje = (typeof schema.messageStatusEnum.enumValues)[number];
export const ESTADOS_DE_RESERVA: readonly EstadoMensaje[] = ["draft", "queued", "sending", "canceled"];

/** La fecha si cae en rango, o null. Para escribir conversations.last_message_at desde la aplicación. */
export function fechaContable(fecha: Date | null): Date | null {
  if (fecha === null) return null;
  const ms = fecha.getTime();
  return ms >= MARCA_MIN.getTime() && ms < MARCA_MAX_EXCLUSIVA.getTime() ? fecha : null;
}

/**
 * SQL: el valor si cae en rango, o NULL. GREATEST ignora los NULL, así que `greatest(actual, sqlSiEnRango(nuevo))`
 * solo avanza la hora con marcas válidas y no deja una hora de 1970 en una conversación sin último mensaje.
 */
export function sqlSiEnRango(valor: SQL): SQL {
  return sql`(case when ${valor} >= ${MARCA_MIN.toISOString()}::timestamptz and ${valor} < ${MARCA_MAX_EXCLUSIVA.toISOString()}::timestamptz then ${valor} end)`;
}

export interface RecalculoUltimoMensaje {
  /** Conversaciones de la organización revisadas. */
  revisadas: number;
  /** Conversaciones cuya hora de último mensaje cambió en esta pasada. */
  cambiadas: number;
}

/**
 * Etapa de orden de la bandeja (D8, C8). Deja conversations.last_message_at en la hora del último mensaje real de
 * cada conversación, o en NULL si no tiene ninguno. Solo escribe last_message_at: no toca unread, lastInboundAt,
 * automode ni version. Es idempotente: una segunda pasada no cambia ninguna fila.
 *
 * Instante de un mensaje: en historial, su marca original (sin fecha inventada); en tiempo real, su marca si la
 * tiene, o la hora de recepción (created_at).
 *
 * Entrada única de la etapa (g). Sin `conversationIds` recalcula toda la organización: la usan el arranque o el
 * gateway tras migrar. Con `conversationIds` se acota a esas conversaciones: el cierre de un chat la llama con su id
 * (TxHistoryMessages, dentro de la misma transacción). Lista vacía: no hace nada.
 */
export async function recalcularUltimoMensaje(
  db: Db,
  organizationId: string,
  conversationIds?: readonly string[],
): Promise<RecalculoUltimoMensaje> {
  if (conversationIds !== undefined && conversationIds.length === 0) return { revisadas: 0, cambiadas: 0 };
  return withTenant(db, organizationId, async (tx) => {
    const m = schema.messages;
    const c = schema.conversations;
    const instante = sql`(case when ${m.origin} = 'history' then ${m.occurredAt} else coalesce(${m.occurredAt}, ${m.createdAt}) end)`;
    // H1: un aviso de sistema (content_type 'system') no cuenta como último mensaje; sigue en la línea de tiempo.
    const ultimo = sql`(select max(${sqlSiEnRango(instante)}) from ${m} where ${m.conversationId} = ${c.id} and ${m.organizationId} = ${organizationId} and ${notInArray(m.status, [...ESTADOS_DE_RESERVA])} and ${m.contentType} <> 'system')`;

    const alcance = and(
      eq(c.organizationId, organizationId),
      conversationIds === undefined ? undefined : inArray(c.id, [...conversationIds]),
    );
    const [conteo] = await tx
      .select({ revisadas: sql<number>`count(*)::int` })
      .from(c)
      .where(alcance);
    const revisadas = conteo?.revisadas ?? 0;
    const cambiadas = await tx
      .update(c)
      .set({ lastMessageAt: ultimo })
      .where(and(alcance, sql`${c.lastMessageAt} is distinct from ${ultimo}`))
      .returning({ id: c.id });
    return { revisadas, cambiadas: cambiadas.length };
  });
}
