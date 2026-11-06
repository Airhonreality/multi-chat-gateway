import type { AnalyzerOutput, ApprovalMode, GeneratorOutput, Severity } from "@agency/contracts";
import type { Finding } from "./grounding";
import type { BudgetState } from "./budget";

export type ActionType = GeneratorOutput["actions"][number]["type"];

/** Configuración de política de una persona (`personas.policy`). */
export interface PersonaPolicy {
  /** `auto_send` envía tras validación; `draft_only` y `approval_required` no envían sin humano. */
  defaultMode: ApprovalMode;
  /** Modo por tipo de acción. Las acciones sin modo explícito requieren aprobación. */
  actionModes: Partial<Record<ActionType, ApprovalMode>>;
  /** Términos prohibidos (POLICY_TERM). */
  prohibitedTerms: string[];
}

export type Decision =
  | { kind: "auto_send"; reasons: string[] }
  | { kind: "draft"; mode: "draft_only" | "approval_required"; reasons: string[] }
  | { kind: "escalate"; reasons: string[] };

export interface PolicyInput {
  analysis: AnalyzerOutput;
  output: GeneratorOutput;
  findings: Finding[];
  windowOpen: boolean;
  budget: BudgetState;
  injectionSuspected: boolean;
  persona: PersonaPolicy;
}

const WARN_SEVERITY: Severity = "warn";
const LOW_CONFIDENCE = 0.5;

function actionMode(persona: PersonaPolicy, type: ActionType): ApprovalMode {
  return persona.actionModes[type] ?? "approval_required";
}

/**
 * Decide qué hacer con un borrador ya validado. Orden fijo: primero el escalado, después el
 * borrador, y solo al final el envío automático. Ninguna regla puede convertir un borrador en envío.
 */
export function decide(input: PolicyInput): Decision {
  const { analysis, output, findings, persona } = input;

  if (analysis.requiresHuman || analysis.sentiment === "hostile") {
    return { kind: "escalate", reasons: ["analyzer_requires_human"] };
  }
  if (output.actions.some((a) => a.type === "handoff")) {
    return { kind: "escalate", reasons: ["handoff"] };
  }

  const reasons: string[] = [];
  if (persona.defaultMode !== "auto_send") reasons.push(`persona_${persona.defaultMode}`);
  if (input.budget === "exhausted") reasons.push("budget_exhausted");
  if (!input.windowOpen) reasons.push("window_closed");
  if (input.injectionSuspected) reasons.push("injection_suspected");
  if (analysis.intent === "complaint") reasons.push("complaint");
  if (output.confidence < LOW_CONFIDENCE) reasons.push("low_confidence");
  for (const f of findings) {
    if (f.severity === WARN_SEVERITY) reasons.push(`warning:${f.ruleCode}`);
  }

  const needsApproval = output.actions.some((a) => actionMode(persona, a.type) === "approval_required");
  if (needsApproval) {
    return {
      kind: "draft",
      mode: "approval_required",
      reasons: ["action_requires_approval", ...reasons],
    };
  }
  if (reasons.length > 0 || persona.defaultMode !== "auto_send") {
    const mode = persona.defaultMode === "approval_required" ? "approval_required" : "draft_only";
    return { kind: "draft", mode, reasons };
  }
  return { kind: "auto_send", reasons: [] };
}
