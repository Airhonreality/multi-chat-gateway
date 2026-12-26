import type { HistoryImportState, HistoryProgress } from "@agency/contracts";
import { strings } from "@/lib/strings";

/** Intervalo de sondeo mientras la importación no está completa (plan 13.5). */
export const HISTORY_POLL_INTERVAL_MS = 3000;

export type HistoryProgressSnapshot = Pick<HistoryProgress, "state" | "chatsTotal" | "chatsComplete">;

/** Porcentaje global (0-100) a partir de chats completos. Una importación completa siempre es 100. */
export function historyPercent(progress: HistoryProgressSnapshot): number {
  if (progress.state === "complete") return 100;
  if (progress.chatsTotal <= 0) return 0;
  const done = Math.min(Math.max(progress.chatsComplete, 0), progress.chatsTotal);
  return Math.round((done / progress.chatsTotal) * 100);
}

/** Sondear solo mientras la importación no está completa. */
export function shouldPollHistory(state: HistoryImportState): boolean {
  return state !== "complete";
}

export type BadgeVariant = "default" | "secondary" | "destructive" | "outline";

/** Insignia de estado de la importación: etiqueta traducida y variante visual. */
export function historyStateBadge(state: HistoryImportState): { label: string; variant: BadgeVariant } {
  const label = strings.history.state[state];
  switch (state) {
    case "importing":
      return { label, variant: "default" };
    case "complete":
      return { label, variant: "secondary" };
    case "failed":
      return { label, variant: "destructive" };
    case "pending":
    case "paused":
    case "partial":
      return { label, variant: "outline" };
  }
}

/** Qué acciones tienen sentido según el estado (se usan para habilitar botones). */
export function historyControlAvailability(progress: Pick<HistoryProgress, "state" | "queueDead">): {
  pause: boolean;
  resume: boolean;
  retryFailed: boolean;
} {
  return {
    pause: progress.state === "pending" || progress.state === "importing",
    resume: progress.state === "paused",
    retryFailed: progress.queueDead > 0,
  };
}

/**
 * Sí la orden de control que quedó pendiente ya la aplicó el gateway. El gateway recoge las órdenes en su
 * siguiente reporte de progreso (que las consume al guardarlo), y ese reporte cambia `updatedAt`. Mientras no
 * cambie, la orden sigue esperando.
 */
export function ordenAplicada(updatedAtAlOrdenar: string, progreso: Pick<HistoryProgress, "updatedAt">): boolean {
  return progreso.updatedAt !== updatedAtAlOrdenar;
}

/** Tamaño legible en unidades binarias. `null` = desconocido. */
export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return strings.common.emptyValue;
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 }).format(value)} ${units[unit]}`;
}

/** Estados en los que la tarjeta de Canales muestra el indicador de avance en la cabecera. */
export function indicadorVisible(state: HistoryImportState): boolean {
  return state === "pending" || state === "importing";
}

/**
 * Texto del indicador de avance en la cabecera. Null cuando no hay que mostrar nada.
 * Con chatsTotal = 0 (cuenta nueva, aún sin lista de chats) dice que se está preparando.
 */
export function textoIndicadorImportacion(progress: HistoryProgressSnapshot): string | null {
  if (!indicadorVisible(progress.state)) return null;
  if (progress.chatsTotal <= 0) return strings.history.indicador.preparando;
  const done = Math.min(Math.max(progress.chatsComplete, 0), progress.chatsTotal);
  return strings.history.indicador.progreso(done, progress.chatsTotal, historyPercent(progress));
}
