import type { HistoryChatState } from "@agency/contracts";
import type { UowPorts, UseCaseResult } from "../application";
import type { Conversation } from "../domain";
import { channelIdentityId } from "../identity";
import { abortUseCase, inUnitOfWork } from "./atomic";
import { routedPhoneJidOfLid } from "./lid-route";

/**
 * Estado de un chat de WhatsApp (H5): fijado, archivado y hora de su última actividad. Lo envía el gateway
 * (contrato HistoryChatState). Un chat sin conversación no se crea aquí: su estado llega con sus mensajes, y un chat sin
 * mensajes no aparece en la bandeja. Actualización parcial: un campo ausente no cambia lo guardado.
 */

export interface RegistrarEstadoChatInput {
  organizationId: string;
  channelId: string;
  state: HistoryChatState;
}

export interface RegistrarEstadoChatOutput {
  /** false si el chat no tiene conversación (no es un error). */
  aplicado: boolean;
}

export async function registrarEstadoChat(
  input: RegistrarEstadoChatInput,
  deps: UowPorts,
): Promise<UseCaseResult<RegistrarEstadoChatOutput>> {
  return inUnitOfWork(deps, async (tx) => {
    const { organizationId, channelId, state } = input;
    if (state.organizationId !== organizationId || state.channelId !== channelId) {
      throw abortUseCase("SCOPE_MISMATCH", "El estado no pertenece a la organización o al canal indicados");
    }
    // Mismo enrutado que el historial: un @lid con número conocido cae en la conversación del número.
    const routedJid =
      (await routedPhoneJidOfLid(tx, { organizationId, channelId, externalId: state.chatJid, alternate: null })) ?? state.chatJid;
    const conversation = await tx.conversations.findByChannelIdentity(channelId, channelIdentityId(organizationId, routedJid));
    if (!conversation || conversation.organizationId !== organizationId) return { aplicado: false };

    const estado: { pinnedAt?: Date | null; archived?: boolean; waConversationTimestamp?: Date | null } = {};
    if (state.pinnedAt !== undefined) estado.pinnedAt = state.pinnedAt === null ? null : new Date(state.pinnedAt);
    if (state.archived !== undefined) estado.archived = state.archived;
    if (state.waConversationAt !== undefined) {
      estado.waConversationTimestamp = state.waConversationAt === null ? null : new Date(state.waConversationAt);
    }
    if (Object.keys(estado).length > 0) await tx.conversations.registrarEstadoChat(conversation.id, organizationId, estado);
    return { aplicado: true };
  });
}

/**
 * Estado de importación de un chat (conversations.history_state). Los cuatro primeros son los que envía el gateway
 * (HistoryChatStateRequest); paused y failed son estados que fija la importación misma.
 */
export type EstadoImportacionChat = "pending" | "importing" | "complete" | "partial" | "paused" | "failed";

export interface RegistrarEstadosImportacionInput {
  organizationId: string;
  channelId: string;
  /** Uno o varios chats. Un lote se aplica en una sola unidad de trabajo (todo o nada). */
  estados: ReadonlyArray<{ chatJid: string; state: EstadoImportacionChat }>;
}

export interface RegistrarEstadosImportacionOutput {
  /** Por chat, en el mismo orden que la entrada. `updated: false` si el chat aún no tiene conversación en el canal. */
  resultados: Array<{ chatJid: string; updated: boolean }>;
}

/**
 * Estado de importación del historial por chat (H5, ruta del gateway de estados de importación). Es la única escritura
 * de `history_state` fuera de la importación: la ruta no escribe la base por su cuenta (R6).
 * El chat se resuelve como en el historial: un @lid con número conocido va a la conversación de su número, y si esa no
 * existe, a la de su propio id. Aplicar dos veces el mismo estado es idempotente.
 */
export async function registrarEstadosImportacion(
  input: RegistrarEstadosImportacionInput,
  deps: UowPorts,
): Promise<UseCaseResult<RegistrarEstadosImportacionOutput>> {
  return inUnitOfWork(deps, async (tx) => {
    const { organizationId, channelId, estados } = input;
    const resultados: RegistrarEstadosImportacionOutput["resultados"] = [];
    for (const { chatJid, state } of estados) {
      const routedJid = await routedPhoneJidOfLid(tx, { organizationId, channelId, externalId: chatJid, alternate: null });
      const candidatos = [...new Set([routedJid, chatJid].filter((j): j is string => j !== null))];
      let conversation: Conversation | null = null;
      for (const jid of candidatos) {
        const found = await tx.conversations.findByChannelIdentity(channelId, channelIdentityId(organizationId, jid));
        if (found && found.organizationId === organizationId) {
          conversation = found;
          break;
        }
      }
      if (!conversation) {
        resultados.push({ chatJid, updated: false });
        continue;
      }
      await tx.conversations.registrarEstadoChat(conversation.id, organizationId, { historyState: state });
      resultados.push({ chatJid, updated: true });
    }
    return { resultados };
  });
}

export interface ReconciliarFijadosInput {
  organizationId: string;
  channelId: string;
  /**
   * Lista COMPLETA de chats fijados del canal, tal como WhatsApp los tiene tras una instantánea completa del app state.
   * Vacía si WhatsApp no tiene ninguno. Nunca se llama con una lista parcial: el gateway solo la envía tras una
   * instantánea completa (ver apps/gateway-baileys/src/app-state-resync.ts).
   */
  chatJids: readonly string[];
}

export interface ReconciliarFijadosOutput {
  /** Conversaciones del canal que estaban fijadas y se desfijan porque no están en la lista. */
  desfijados: number;
  /**
   * Presente solo si no se desfijó nada porque la lista tenía una entrada que no se pudo resolver (un @lid sin número
   * conocido): sin ella no se sabe si WhatsApp tiene fijado ese chat.
   */
  motivo?: "lista_incompleta";
}

/**
 * Reconciliación de fijados (R3). Un desfijado en WhatsApp mientras el gateway estaba desconectado no llega nunca como
 * evento: la instantánea completa sí lo trae (el fijado ausente significa "no fijado"). Deja `pinned_at = null` en las
 * conversaciones del canal con fijado que no están en la lista, y no toca las demás. Lee todas las conversaciones
 * fijadas antes de escribir, y escribe por el mismo puerto que el resto del estado de chat (R6). Idempotente.
 *
 * Un chat de la lista se compara también por su id original (además del enrutado de su @lid): ante la duda, un fijado no
 * se quita. Si alguna entrada de la lista no se puede resolver (un @lid sin número conocido en la base), no se desfija
 * nada del canal y se devuelve `motivo: "lista_incompleta"`: la entrada podría ser un fijado de WhatsApp.
 */
export async function reconciliarFijados(
  input: ReconciliarFijadosInput,
  deps: UowPorts,
): Promise<UseCaseResult<ReconciliarFijadosOutput>> {
  return inUnitOfWork(deps, async (tx) => {
    const { organizationId, channelId, chatJids } = input;
    const fijadas = await tx.conversations.listPinnedByChannel(organizationId, channelId);

    const enLista = new Set<string>();
    let sinResolver = false;
    for (const jid of new Set(chatJids)) {
      const routedJid = await routedPhoneJidOfLid(tx, { organizationId, channelId, externalId: jid, alternate: null });
      enLista.add(channelIdentityId(organizationId, jid));
      if (routedJid !== null) enLista.add(channelIdentityId(organizationId, routedJid));
      else if (jid.endsWith("@lid")) sinResolver = true;
    }
    if (sinResolver) return { desfijados: 0, motivo: "lista_incompleta" };

    let desfijados = 0;
    for (const conversation of fijadas) {
      if (conversation.identityId === null || enLista.has(conversation.identityId)) continue;
      await tx.conversations.registrarEstadoChat(conversation.id, organizationId, { pinnedAt: null });
      desfijados += 1;
    }
    return { desfijados };
  });
}
