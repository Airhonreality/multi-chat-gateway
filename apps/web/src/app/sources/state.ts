import type { SyncFailureReason } from "@/app/canales/sync-policy";

/** Estado de una sincronización (fila o todas). Sin valores de credenciales. */
export interface SyncState {
  status: "idle" | "ok" | "error";
  /** Motivo del fallo, si lo hay (código; el texto sale de strings.ts). */
  reason?: SyncFailureReason | "generic" | null;
  /** Número de canales sincronizados bien y total (solo en "sincronizar todo"). */
  ok?: number;
  total?: number;
  at?: string;
}

export const INITIAL_SYNC_STATE: SyncState = { status: "idle" };
