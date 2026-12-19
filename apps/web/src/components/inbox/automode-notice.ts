import type { Automode } from "./three-column-inbox";

/** Tiempo durante el que se ofrece "Deshacer" tras cambiar de modo (CG-14). */
export const UNDO_WINDOW_MS = 5000;

export interface AutomodeSnapshot {
  conversationId: string;
  automode: Automode;
}

/** "toggle": cambio explícito de modo (atajo, paleta, lista o cabecera). "send": un envío manual lo pasó a humano (D-15). */
export type AutomodeChangeCause = "toggle" | "send";

export interface AutomodeChangeNotice {
  conversationId: string;
  /** Modo al que se volvería con "Deshacer". */
  previous: Automode;
  /** Modo actual tras el cambio. */
  current: Automode;
  cause: AutomodeChangeCause;
}

export function oppositeAutomode(automode: Automode): Automode {
  return automode === "AI_ON" ? "HUMAN" : "AI_ON";
}

/**
 * Devuelve el aviso de cambio de modo si la misma conversación pasó de un modo a otro.
 * Un cambio de conversación (o la primera lectura) no produce aviso.
 */
export function automodeChangeNotice(
  previous: AutomodeSnapshot | null,
  next: AutomodeSnapshot,
  cause: AutomodeChangeCause = "toggle",
): AutomodeChangeNotice | null {
  if (!previous || previous.conversationId !== next.conversationId) return null;
  if (previous.automode === next.automode) return null;
  return { conversationId: next.conversationId, previous: previous.automode, current: next.automode, cause };
}
