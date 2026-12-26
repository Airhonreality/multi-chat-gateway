import { HistoryProgress } from "@agency/contracts";

export type StatusResult = { ok: true; progress: HistoryProgress } | { ok: false };

/** Consulta el estado de la importación del historial (`/api/history/status`). Nunca lanza: devuelve `ok: false`. */
export async function fetchHistoryStatus(query: string): Promise<StatusResult> {
  try {
    const response = await fetch(`/api/history/status${query}`, { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) return { ok: false };
    const parsed = HistoryProgress.safeParse(await response.json());
    return parsed.success ? { ok: true, progress: parsed.data } : { ok: false };
  } catch {
    return { ok: false };
  }
}
