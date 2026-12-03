import type { Permission } from "@/lib/auth/policy";
import { requireSession } from "@/lib/auth/guard";
import type { Session } from "@/lib/auth/types";
import { getRuntime } from "@/lib/runtime";
import { logger } from "@/lib/log/logger";
import { historyPortsOf, type HistoryPorts } from "./ports";
import { HISTORY_NOT_WIRED, historyError } from "./responses";

export interface SessionHistoryContext {
  session: Session;
  ports: HistoryPorts;
}

/**
 * Envoltorio de las rutas de historial de la UI: sesión con el permiso indicado (401/403 del guard),
 * puertos de historial del contenedor (501 si no están cableados) y manejo de errores (503).
 */
export async function withSessionHistory(
  request: Request,
  permission: Permission,
  handler: (ctx: SessionHistoryContext) => Promise<Response>,
): Promise<Response> {
  const guard = await requireSession(request, permission);
  if (!guard.ok) return guard.response;

  try {
    const runtime = await getRuntime();
    const ports = historyPortsOf(runtime.container);
    if (!ports) return HISTORY_NOT_WIRED();
    return await handler({ session: guard.session, ports });
  } catch (error) {
    logger.error("history.session.failed", { error: error instanceof Error ? error.name : "unknown" });
    return historyError(503, "HISTORY_UNAVAILABLE", "El historial no está disponible temporalmente.");
  }
}
