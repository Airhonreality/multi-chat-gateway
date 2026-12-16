import type { Finding } from "./grounding";
import {
  checkAvailability,
  checkGrounding,
  checkLanguage,
  checkLength,
  checkPersonalData,
  checkProductIds,
  checkProhibitedTerms,
  type Figure,
} from "./grounding";

export interface DeterministicInput {
  reply: string;
  /** Cifras devueltas por las herramientas de este turno. */
  toolFigures: Figure[];
  toolSkus: string[];
  /**
   * Resultados completos de las herramientas del turno que salieron bien. Para
   * UNSUPPORTED_AVAILABILITY, una afirmación de negocio necesita que un campo de identificación
   * (nombre o descripción) de algún resultado contenga su sujeto completo (ver grounding.ts).
   */
  toolValues: unknown[];
  prohibitedTerms: string[];
  maxTextLength: number;
  allowedDigits: string[];
  internalNotes: string | null;
  language: string;
  staleAfterDays: number;
}

/**
 * Capa determinista del validador (sin LLM). Todas las reglas se evalúan siempre para que el
 * registro de hallazgos sea completo.
 */
export function validateDeterministic(input: DeterministicInput): Finding[] {
  return [
    ...checkGrounding(input.reply, input.toolFigures, { staleAfterDays: input.staleAfterDays }),
    ...checkProductIds(input.reply, input.toolSkus),
    ...checkAvailability(input.reply, input.toolValues),
    ...checkProhibitedTerms(input.reply, input.prohibitedTerms),
    ...checkPersonalData(input.reply, input.allowedDigits, input.internalNotes),
    ...checkLength(input.reply, input.maxTextLength),
    ...checkLanguage(input.reply, input.language),
  ];
}

/** Un bloqueo determinista impide el envío y el juez no puede aprobarlo. */
export function hasBlock(findings: Finding[]): boolean {
  return findings.some((f) => f.severity === "block");
}

/** Texto de realimentación para la única reescritura. No repite el contenido del cliente. */
export function feedbackFor(findings: Finding[]): string {
  const codes = [...new Set(findings.map((f) => f.ruleCode))].join(", ");
  const lineas = [
    `REESCRIBE. El borrador anterior no superó la validación (${codes}).`,
    "Usa solo cifras que aparezcan en resultados de herramientas, no ofrezcas descuentos ni plazos no verificados,",
    "y no incluyas datos personales ni internos.",
  ];
  if (findings.some((f) => f.ruleCode === "UNSUPPORTED_AVAILABILITY")) {
    lineas.push(
      "No afirmes disponibilidad, existencia, precios ni plazos que no estén en resultados de herramientas de esta conversación;",
      "si no hay resultado, dilo y ofrece derivar a una persona.",
    );
  }
  return lineas.join(" ");
}
