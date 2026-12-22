import type { HistoryChatState } from "@agency/contracts";
import type { UowPorts, UseCaseResult } from "../application";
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
