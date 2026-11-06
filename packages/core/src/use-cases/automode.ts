import type { ApplicationPorts, SetAutomodeInput, UseCaseResult } from "../application";
import { canTransitionAutomode } from "../domain";
import { err, ok } from "../ports";
import type { RuntimeDeps } from "./messaging";

export interface SetAutomodeOutput {
  conversationId: string;
  automode: "AI_ON" | "HUMAN";
  version: number;
}

/**
 * Activa o desactiva la IA de una conversación. Si el llamador pasa `expectedVersion` y la
 * conversación cambió (p. ej. el operador escribió), la operación se rechaza con
 * CONCURRENT_UPDATE. Cada cambio avanza la versión, lo que invalida las ejecuciones de IA en vuelo.
 */
export async function setAutomode(
  input: SetAutomodeInput,
  deps: Pick<ApplicationPorts, "conversations"> & RuntimeDeps,
): Promise<UseCaseResult<SetAutomodeOutput>> {
  const conversation = await deps.conversations.findById(input.conversationId, input.organizationId);
  if (!conversation) return err({ code: "NOT_FOUND", message: "Conversación no encontrada" });

  if (input.expectedVersion !== null && input.expectedVersion !== conversation.version) {
    return err({
      code: "CONCURRENT_UPDATE",
      message: "La conversación cambió mientras decidías; revisa el estado actual",
    });
  }
  if (!canTransitionAutomode(conversation.automode, input.automode)) {
    return err({
      code: "INVALID_TRANSITION",
      message: `La conversación ya está en modo ${input.automode}`,
    });
  }

  const version = conversation.version + 1;
  await deps.conversations.save({
    ...conversation,
    automode: input.automode,
    automodeReason: input.reason?.trim() ? input.reason.trim() : null,
    version,
    updatedAt: deps.clock.now(),
  });
  return ok({ conversationId: conversation.id, automode: input.automode, version });
}

export interface AssignConversationInput {
  organizationId: string;
  conversationId: string;
  /** Operador al que se asigna, o null para quitar la asignación. */
  membershipId: string | null;
}

/** Asigna la conversación a un operador. No cambia el modo de IA ni la versión. */
export async function assignConversation(
  input: AssignConversationInput,
  deps: Pick<ApplicationPorts, "conversations">,
): Promise<UseCaseResult<{ conversationId: string; assigneeMembershipId: string | null }>> {
  const conversation = await deps.conversations.findById(input.conversationId, input.organizationId);
  if (!conversation) return err({ code: "NOT_FOUND", message: "Conversación no encontrada" });
  await deps.conversations.save({ ...conversation, assigneeMembershipId: input.membershipId });
  return ok({ conversationId: conversation.id, assigneeMembershipId: input.membershipId });
}
