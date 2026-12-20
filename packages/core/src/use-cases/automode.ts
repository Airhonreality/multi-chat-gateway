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
const AUTOMODE_RETRIES = 3;

export async function setAutomode(
  input: SetAutomodeInput,
  deps: Pick<ApplicationPorts, "conversations"> & RuntimeDeps,
): Promise<UseCaseResult<SetAutomodeOutput>> {
  const reason = input.reason?.trim() ? input.reason.trim() : null;

  for (let attempt = 0; attempt < AUTOMODE_RETRIES; attempt++) {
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

    // CAS atómico sobre la versión leída. Si otra escritura se intercala, la fila no coincide
    // y no se aplica nada. Con versión fijada por el operador, el conflicto se devuelve tal cual;
    // sin versión fijada se vuelve a leer y se reintenta, como el envío del operador.
    const saved = await deps.conversations.setAutomodeIfVersion(
      conversation.id,
      input.organizationId,
      conversation.version,
      input.automode,
      reason,
    );
    if (saved) {
      return ok({ conversationId: conversation.id, automode: input.automode, version: saved.version });
    }
    if (input.expectedVersion !== null) break;
  }
  return err({
    code: "CONCURRENT_UPDATE",
    message: "La conversación cambió mientras decidías; revisa el estado actual",
  });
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
  // Escritura atómica del operador asignado: no reescribe con la lectura de arriba (D97).
  await deps.conversations.setAssignee(conversation.id, input.organizationId, input.membershipId);
  return ok({ conversationId: conversation.id, assigneeMembershipId: input.membershipId });
}
