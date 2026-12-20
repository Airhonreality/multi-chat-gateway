import type { TxRepos, UowPorts, UseCaseResult } from "../application";
import { ok } from "../ports";
import { planificarOrdenChat } from "../pipeline/orden-historial";
import { abortUseCase } from "./atomic";
import { requireHistory } from "./history";

/**
 * Etapa de reparación del orden de la bandeja (R2, D111). Recalcula, por conversación, el `seq` de cada mensaje en su
 * posición cronológica (instante, providerMessageId), `lastSeq` (= número de mensajes) y `last_message_at` (= el máximo
 * instante contable). Es la misma regla que usa la ingesta, así que sobre datos ya ingeridos corrige lo que el cierre
 * de lote no llegó a fijar.
 *
 * - Idempotente: un chat ya correcto no recibe ninguna escritura, y una segunda pasada no cambia nada.
 * - Cada chat va en su propia unidad de trabajo: un chat que falla no detiene la pasada ni deja el chat a medias.
 * - `dryRun: true` calcula y cuenta lo que cambiaría, sin escribir. Los contadores son los mismos que daría la pasada real.
 * - Toda escritura pasa por los repositorios de la unidad de trabajo (R6): no hay SQL directo aquí.
 */

export interface RepararOrdenHistorialInput {
  organizationId: string;
  /** true: solo cuenta lo que cambiaría. false: aplica los cambios. */
  dryRun: boolean;
}

export interface RepararOrdenHistorialOutput {
  dryRun: boolean;
  /** Conversaciones de la organización revisadas. */
  chats: number;
  /** Conversaciones que tienen (o tendrían, en dry-run) algún cambio. */
  chatsCorregidos: number;
  /** Mensajes cuyo seq cambia. */
  mensajesRenumerados: number;
  /** Conversaciones cuyo lastSeq cambia. */
  lastSeqCorregidos: number;
  /** Conversaciones cuyo last_message_at cambia. */
  lastMessageAtCorregidos: number;
  /** Conversaciones que fallaron. Su id se omite a propósito: solo se cuentan. */
  fallidos: number;
}

export type RepararOrdenHistorialDeps = UowPorts;

export async function repararOrdenHistorial(
  input: RepararOrdenHistorialInput,
  deps: RepararOrdenHistorialDeps,
): Promise<UseCaseResult<RepararOrdenHistorialOutput>> {
  const { organizationId, dryRun } = input;
  const ids = await deps.uow.run(async (tx) =>
    (await tx.conversations.listByOrganization(organizationId)).map((c) => c.id),
  );

  const salida: RepararOrdenHistorialOutput = {
    dryRun,
    chats: ids.length,
    chatsCorregidos: 0,
    mensajesRenumerados: 0,
    lastSeqCorregidos: 0,
    lastMessageAtCorregidos: 0,
    fallidos: 0,
  };

  for (const conversationId of ids) {
    try {
      const cambios = await deps.uow.run((tx) => repararChat(tx, organizationId, conversationId, dryRun));
      if (cambios === null) continue;
      if (cambios.reasignaciones === 0 && !cambios.lastSeq && !cambios.lastMessageAt) continue;
      salida.chatsCorregidos += 1;
      salida.mensajesRenumerados += cambios.reasignaciones;
      if (cambios.lastSeq) salida.lastSeqCorregidos += 1;
      if (cambios.lastMessageAt) salida.lastMessageAtCorregidos += 1;
    } catch {
      // Un chat que falla no detiene la pasada: se cuenta y el siguiente cierre de lote o la siguiente pasada lo reintenta.
      salida.fallidos += 1;
    }
  }
  return ok(salida);
}

/** Repara un chat dentro de la unidad de trabajo del llamador. Devuelve lo que cambió (o cambiaría). */
async function repararChat(
  tx: TxRepos,
  organizationId: string,
  conversationId: string,
  dryRun: boolean,
): Promise<{ reasignaciones: number; lastSeq: boolean; lastMessageAt: boolean } | null> {
  const conversation = await tx.conversations.findById(conversationId, organizationId);
  if (!conversation) return null;
  const messages = await tx.messages.findByConversation(conversationId, organizationId);
  const plan = planificarOrdenChat(messages, {
    lastSeq: conversation.lastSeq,
    lastMessageAt: conversation.lastMessageAt,
  });
  const cambios = {
    reasignaciones: plan.reasignaciones.length,
    lastSeq: plan.lastSeqCambia,
    lastMessageAt: plan.lastMessageAtCambia,
  };
  if (dryRun || (cambios.reasignaciones === 0 && !cambios.lastSeq && !cambios.lastMessageAt)) return cambios;

  const history = requireHistory(tx);
  if (plan.reasignaciones.length > 0) {
    await history.assignSeqs(conversationId, organizationId, plan.reasignaciones);
  }
  if (plan.lastSeqCambia) {
    // CAS sobre la versión leída: si otra escritura se intercaló, el chat se reintenta en la siguiente pasada.
    const fijado = await tx.conversations.setLastSeqIfVersion(
      conversationId,
      organizationId,
      conversation.version,
      plan.lastSeqEsperado,
    );
    if (!fijado) throw abortUseCase("CONCURRENT_UPDATE", "La conversación cambió durante la reparación del orden");
  }
  if (plan.lastMessageAtCambia) {
    // Valor exacto (no solo hacia arriba): la misma regla que ultimoInstanteContable, aplicada por la base.
    await history.recalcularUltimoMensaje(conversationId, organizationId);
  }
  return cambios;
}
