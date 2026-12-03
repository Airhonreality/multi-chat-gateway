/** Paso activo del asistente de WhatsApp (1.5). Lógica pura. */
export type WizardStep = "connect" | "scan" | "done";

export function wizardStepOf(input: { hasChannel: boolean; hasHeartbeat: boolean; online: boolean }): WizardStep {
  if (!input.hasChannel || !input.hasHeartbeat) return "connect";
  return input.online ? "done" : "scan";
}
