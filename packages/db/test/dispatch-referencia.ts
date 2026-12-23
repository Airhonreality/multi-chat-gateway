import { and, eq, sql } from "drizzle-orm";
import { type Db, type Tx, withTenant } from "../src/connection";
import { casAdvanceConversation, setAutomodeIfVersionInTx } from "../src/repositories";
import * as schema from "../src/schema";

/*
 * Referencia de prueba del despacho con CAS (docs/03 §4.2). NO es código de servicio: el despacho de producción es
 * `dispatchMessage` de core (R6). Este espejo sirve a las pruebas de CAS de la base y a la comparación con core en
 * concurrency.pg.test.ts. Por eso vive en test/ y no se exporta desde @agency/db.
 */

// ---------------------------------------------------------------------------
// Despacho de mensajes con CAS (docs/03 §4.2)
// ---------------------------------------------------------------------------

export interface DispatchInput {
  organizationId: string;
  conversationId: string;
  actor: "human" | "ai";
  /** Obligatorio para la IA: la versión que leyó al empezar. `null` para humanos. */
  expectedVersion: number | null;
  text: string;
  actorMembershipId?: string | null;
  aiRunId?: string | null;
}

/**
 * Resultado del despacho. `modeChanged` es true cuando un envío humano con la IA activa pasó la
 * conversación a HUMAN en esta misma transacción (D-15). Igual que `DispatchMessageOutput` de core.
 */
export type DispatchResult =
  | { canceled: false; messageId: string; seq: number; version: number; reason: null; modeChanged: boolean }
  | {
      canceled: true;
      messageId: null;
      seq: null;
      version: null;
      reason: "automode_changed" | "not_found";
      modeChanged: false;
    };

/** Mismo texto que HUMAN_REPLY_REASON en packages/core/src/use-cases/messaging.ts. */
const HUMAN_REPLY_REASON = "Respuesta manual del operador";

/**
 * Una transacción: CAS sobre la conversación, inserción del mensaje y del evento en outbox.
 * Si la IA llega tarde (automode o versión cambiados), no envía: guarda un borrador.
 */
export async function dispatchMessage(db: Db, input: DispatchInput): Promise<DispatchResult> {
  if (input.actor === "ai" && input.expectedVersion === null) {
    throw new Error("dispatchMessage: la IA debe indicar expectedVersion");
  }
  return withTenant(db, input.organizationId, (tx) => dispatchInTx(tx, input));
}

/** Paso de despacho dentro de una transacción ya abierta. Expuesto para pruebas de concurrencia. */
export async function dispatchInTx(tx: Tx, input: DispatchInput): Promise<DispatchResult> {
  const isAi = input.actor === "ai";
  const cas = await casAdvanceConversation(tx, {
    id: input.conversationId,
    organizationId: input.organizationId,
    expectedVersion: input.expectedVersion,
    requireAiOn: isAi,
  });

  if (!cas) {
    if (isAi) {
      await tx.insert(schema.aiDrafts).values({
        organizationId: input.organizationId,
        conversationId: input.conversationId,
        messageId: null,
        aiRunId: input.aiRunId ?? null,
        reason: "automode_changed",
        body: input.text,
        actions: [],
        status: "pending",
      });
      return { canceled: true, messageId: null, seq: null, version: null, reason: "automode_changed", modeChanged: false };
    }
    return { canceled: true, messageId: null, seq: null, version: null, reason: "not_found", modeChanged: false };
  }

  // D-15: un envío humano con la IA activa pasa la conversación a HUMAN en la misma transacción.
  // La fila ya está bloqueada por el CAS anterior, así que la lectura de automode es estable.
  // El cambio usa el CAS de modo sobre la versión recién avanzada. Si falla, se lanza error y la
  // transacción entera se revierte: el mensaje no se envía (igual que core).
  let version = cas.version;
  let modeChanged = false;
  if (!isAi) {
    const [current] = await tx
      .select({ automode: schema.conversations.automode })
      .from(schema.conversations)
      .where(and(
        eq(schema.conversations.id, input.conversationId),
        eq(schema.conversations.organizationId, input.organizationId),
      ));
    modeChanged = current?.automode === "AI_ON";
    if (modeChanged) {
      const switched = await setAutomodeIfVersionInTx(tx, {
        id: input.conversationId,
        organizationId: input.organizationId,
        expectedVersion: cas.version,
        automode: "HUMAN",
        reason: HUMAN_REPLY_REASON,
      });
      if (!switched) throw new Error("La conversación cambió; recarga antes de enviar");
      version = switched.version;
    }
  }

  const messageId = crypto.randomUUID();
  await tx.insert(schema.messages).values({
    id: messageId,
    organizationId: input.organizationId,
    conversationId: input.conversationId,
    channelId: sql`(select channel_id from conversations where id = ${input.conversationId})`,
    seq: cas.lastSeq,
    direction: "outbound",
    authorType: isAi ? "ai" : "human",
    authorMembershipId: isAi ? null : (input.actorMembershipId ?? null),
    aiRunId: isAi ? (input.aiRunId ?? null) : null,
    contentType: "text",
    body: input.text,
    content: { type: "text", text: input.text },
    status: "queued",
    clientRef: messageId,
  });

  await tx
    .insert(schema.outbox)
    .values({
      organizationId: input.organizationId,
      aggregateType: "message",
      aggregateId: messageId,
      kind: "message.send",
      payload: { messageId, conversationId: input.conversationId },
      dedupeKey: messageId,
      status: "pending",
      nextAttemptAt: sql`now()`,
    })
    .onConflictDoNothing({ target: [schema.outbox.kind, schema.outbox.dedupeKey] });

  return { canceled: false, messageId, seq: cas.lastSeq, version, reason: null, modeChanged };
}

