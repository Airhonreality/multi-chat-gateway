import type { AiDraftRepository, MessagingPorts, UowPorts } from "../application";
import type { RuntimeDeps } from "../use-cases/messaging";
import { dispatchMessage } from "../use-cases/messaging";
import { setAutomode } from "../use-cases/automode";
import type { AiContext } from "./context";
import type { Decision } from "./policy";
import type { GeneratorOutput } from "@agency/contracts";

export type DispatchDeps = MessagingPorts & RuntimeDeps & UowPorts & { aiDrafts: AiDraftRepository };

export type DispatchResult =
  | { kind: "sent"; messageId: string }
  | { kind: "draft"; draftId: string; reason: string }
  | { kind: "escalated"; draftId: string | null; reason: string }
  | { kind: "error"; code: string; message: string };

/** Motivo de borrador cuando el CAS de despacho cancela un envío automático. */
const CANCEL_REASON: Record<string, string> = {
  AUTOMODE_HUMAN: "automode_changed",
  VERSION_CONFLICT: "version_conflict",
  WINDOW_CLOSED: "window_closed",
};

async function createDraft(
  deps: DispatchDeps,
  ctx: AiContext,
  aiRunId: string,
  reason: string,
  body: string,
  actions: GeneratorOutput["actions"],
): Promise<string> {
  return deps.aiDrafts.create({
    organizationId: ctx.organizationId,
    conversationId: ctx.conversationId,
    messageId: null,
    aiRunId,
    reason,
    body,
    actions,
    status: "pending",
    decidedByMembershipId: null,
    decidedAt: null,
  });
}

/**
 * Último paso: ejecuta la decisión. El envío automático usa el mismo caso de uso que el operador
 * (`dispatchMessage`) con CAS sobre la versión leída; si el CAS cancela, la respuesta queda como
 * borrador. El escalado pasa la conversación a HUMAN con `automodeReason = 'escalation'`.
 */
export async function dispatchDecision(
  input: {
    ctx: AiContext;
    aiRunId: string;
    decision: Decision;
    body: string | null;
    actions: GeneratorOutput["actions"];
  },
  deps: DispatchDeps,
): Promise<DispatchResult> {
  const { ctx, aiRunId, decision, body, actions } = input;
  const reason = decision.reasons[0] ?? decision.kind;

  if (decision.kind === "auto_send") {
    if (body === null) return { kind: "error", code: "EMPTY_BODY", message: "Sin texto para enviar" };
    const r = await dispatchMessage(
      {
        organizationId: ctx.organizationId,
        conversationId: ctx.conversationId,
        intent: { kind: "text", text: body },
        actor: "ai",
        expectedVersion: ctx.expectedVersion,
        actorMembershipId: null,
      },
      deps,
    );
    if (!r.ok) return { kind: "error", code: r.error.code, message: r.error.message };
    if (!r.value.canceled) return { kind: "sent", messageId: r.value.messageId ?? "" };
    const cancelReason = CANCEL_REASON[r.value.reason ?? ""] ?? "canceled";
    const draftId = await createDraft(deps, ctx, aiRunId, cancelReason, body, actions);
    return { kind: "draft", draftId, reason: cancelReason };
  }

  if (decision.kind === "draft") {
    if (body === null) return { kind: "error", code: "EMPTY_BODY", message: "Sin texto para el borrador" };
    const draftId = await createDraft(deps, ctx, aiRunId, reason, body, actions);
    return { kind: "draft", draftId, reason };
  }

  // Escalado: la IA deja de responder. Un conflicto de versión no revierte el escalado: el humano
  // ya tiene el hilo o acaba de cambiarlo.
  await setAutomode(
    {
      organizationId: ctx.organizationId,
      conversationId: ctx.conversationId,
      automode: "HUMAN",
      reason: "escalation",
      actorMembershipId: null,
      expectedVersion: ctx.expectedVersion,
    },
    deps,
  );
  const draftId =
    body === null ? null : await createDraft(deps, ctx, aiRunId, "validator_rejected", body, actions);
  return { kind: "escalated", draftId, reason };
}
