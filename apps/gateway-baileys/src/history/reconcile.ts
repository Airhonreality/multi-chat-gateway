import type { Logger } from "pino";
import type { HistoryVerifyChat, HistoryVerifyResult } from "@agency/contracts";
import type { HistoryCore } from "../protocol";
import { maskJid } from "./identity";
import type { ChatRow, HistoryStore, MessageIndexEntry } from "./store";

/**
 * Reconciliación cola ↔ base (docs/ux-review, pieza C). La base de la app es la fuente de verdad de los
 * mensajes; la cola dice qué chats se dan por completos. Un chat "complete" solo se mantiene si la base
 * confirma sus dos anclas y tiene al menos tantos mensajes como el gateway importó:
 *
 *   - ancla antigua: el mensaje más antiguo que WhatsApp devolvió (el cursor de backfill) existe en la base.
 *   - ancla reciente: el mensaje hecho más reciente de la cola existe en la base (cubre una restauración
 *     que devolvió la base a una hora anterior: el cursor antiguo sigue existiendo, lo nuevo no).
 *   - recuento: los mensajes del chat en la base son >= los mensajes hechos de ese chat en la cola.
 *
 * Si falla, el chat vuelve a pendiente con su cursor original y sus mensajes ya hechos se reencolan
 * (la ingesta es idempotente por id de WhatsApp). No se borra ningún mensaje.
 *
 * Solo se toca un chat si la base respondió a TODOS los chats de la pasada. Si la base no responde, no se
 * reabre nada y se registra.
 */

export const RECONCILE_INTERVAL_MS = 60 * 60_000;
/** Chats por petición a la base (el contrato admite hasta 500). */
const VERIFY_BATCH = 200;

export type ReconcileMode = "report" | "apply";
export type ReconcileReason = "sin_conversacion" | "ancla_antigua_ausente" | "ancla_reciente_ausente" | "mensajes_insuficientes";

export interface ReconcileSummary {
  mode: ReconcileMode;
  /** Chats "complete" comprobados contra la base. */
  checked: number;
  ok: number;
  failing: number;
  /** Chats reabiertos (0 en modo informe). */
  reopened: number;
  /** Elementos de la cola reencolados al reabrir. */
  requeued: number;
  /** Chats que no se miran porque tienen elementos sin terminar. */
  skippedPending: number;
  /** Chats sin cursor: no hay ancla que comprobar. */
  skippedNoCursor: number;
  /** Chats de los que la base no devolvió respuesta: no se evalúan ni se reabren. */
  skippedNoAnswer: number;
  /** true si la base no respondió: no se reabrió nada. */
  unavailable: boolean;
  /**
   * true si ningún chat comprobado tiene conversación en la base: síntoma de que el gateway no está
   * vinculado a esa base (otra organización o canal), no de huecos. En ese caso no se reabre nada.
   */
  scopeSuspect: boolean;
  durationMs: number;
}

export interface ReconcileDeps {
  store: HistoryStore;
  core: Pick<HistoryCore, "verifyChats">;
  logger: Logger;
  now: () => number;
}

/** Criterio de un chat. Función pura: decide con lo que devolvió la base y lo que dice la cola. */
export function evaluateChat(probe: HistoryVerifyChat, result: HistoryVerifyResult): ReconcileReason[] {
  if (!result.conversationFound) return ["sin_conversacion"];
  const reasons: ReconcileReason[] = [];
  if (probe.oldestProviderId !== null && !result.oldestFound) reasons.push("ancla_antigua_ausente");
  if (probe.newestProviderId !== null && !result.newestFound) reasons.push("ancla_reciente_ausente");
  if (result.messageCount < probe.expectedMessages) reasons.push("mensajes_insuficientes");
  return reasons;
}

/** id de WhatsApp del cursor (el mensaje más antiguo conocido), o null si no hay cursor válido. */
function oldestIdOf(chat: ChatRow): string | null {
  if (chat.oldestKey === null) return null;
  try {
    const parsed = JSON.parse(chat.oldestKey) as { id?: unknown };
    return typeof parsed.id === "string" && parsed.id.length > 0 ? parsed.id : null;
  } catch {
    return null;
  }
}

/** Pasada de reconciliación. `report` evalúa y registra sin reabrir nada. */
export async function reconcileChats(deps: ReconcileDeps, mode: ReconcileMode): Promise<ReconcileSummary> {
  const started = deps.now();
  const summary: ReconcileSummary = {
    mode,
    checked: 0,
    ok: 0,
    failing: 0,
    reopened: 0,
    requeued: 0,
    skippedPending: 0,
    skippedNoCursor: 0,
    skippedNoAnswer: 0,
    unavailable: false,
    scopeSuspect: false,
    durationMs: 0,
  };
  const finish = (): ReconcileSummary => {
    summary.durationMs = deps.now() - started;
    deps.logger.info({ ...summary }, "history.reconcile_summary");
    return summary;
  };

  const index = deps.store.messageIndex();
  const probes: HistoryVerifyChat[] = [];
  for (const chat of deps.store.chatsInState("complete")) {
    const entry: MessageIndexEntry | undefined = index.get(chat.jid);
    if (entry && entry.unsettled > 0) {
      summary.skippedPending += 1;
      continue;
    }
    const oldestId = oldestIdOf(chat);
    if (oldestId === null) {
      summary.skippedNoCursor += 1;
      continue;
    }
    probes.push({
      chatJid: chat.jid,
      oldestProviderId: oldestId,
      newestProviderId: entry?.newestId ?? null,
      expectedMessages: entry?.expected ?? 0,
    });
  }

  // Fase 1: preguntar a la base por todos los chats. Si una petición falla, no se toca ningún chat.
  const answers = new Map<string, HistoryVerifyResult>();
  try {
    for (let i = 0; i < probes.length; i += VERIFY_BATCH) {
      const slice = probes.slice(i, i + VERIFY_BATCH);
      const results = await deps.core.verifyChats(slice);
      for (const result of results) answers.set(result.chatJid, result);
    }
  } catch (error) {
    summary.unavailable = true;
    deps.logger.warn(
      { mode, error: error instanceof Error ? error.message : String(error) },
      "history.reconcile_unavailable",
    );
    return finish();
  }

  // Freno: si ningún chat comprobado tiene conversación en la base, el gateway no está vinculado a esa base.
  // Reabrir 800 chats por eso no arregla nada y encola mensajes que la base no admitirá.
  const verified = probes.filter((probe) => answers.has(probe.chatJid));
  const withoutConversation = verified.filter((probe) => answers.get(probe.chatJid)?.conversationFound === false).length;
  summary.scopeSuspect = verified.length > 0 && withoutConversation === verified.length;
  if (summary.scopeSuspect) {
    deps.logger.warn({ mode, checked: verified.length }, "history.reconcile_scope_suspect");
  }
  const canApply = mode === "apply" && !summary.scopeSuspect;

  // Fase 2: evaluar y, en modo apply, reabrir los que fallan.
  for (const probe of probes) {
    const result = answers.get(probe.chatJid);
    if (!result) {
      // La base no contestó por este chat: no hay criterio, no se reabre.
      summary.skippedNoAnswer += 1;
      continue;
    }
    summary.checked += 1;
    const reasons = evaluateChat(probe, result);
    if (reasons.length === 0) {
      summary.ok += 1;
      continue;
    }
    summary.failing += 1;
    let requeued = 0;
    if (canApply) {
      requeued = deps.store.reopenChat(probe.chatJid, deps.now());
      summary.reopened += 1;
      summary.requeued += requeued;
    }
    deps.logger.warn(
      {
        chat: maskJid(probe.chatJid),
        applied: canApply,
        reasons,
        expectedMessages: probe.expectedMessages,
        appMessages: result.messageCount,
        oldestFound: result.oldestFound,
        newestFound: result.newestFound,
        requeued,
      },
      "history.reconcile_reopen",
    );
  }

  return finish();
}
