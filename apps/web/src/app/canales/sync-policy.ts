/*
 * Política de sincronización de canales (1.2, 1.3). Lógica pura: sin base ni red, para poder probarla.
 */

/** Umbral de la sincronización automática al abrir la app. */
export const AUTO_SYNC_STALE_MS = 15 * 60 * 1000;

/** Un latido más antiguo que esto cuenta el gateway como no disponible. */
export const GATEWAY_FRESH_MS = 5 * 60 * 1000;

export type SyncFailureReason =
  | "gateway_missing"
  | "gateway_never_connected"
  | "gateway_offline"
  | "cloud_unreachable";

/** Resultado guardado de la última sincronización de un canal (solo código y fecha; nunca valores). */
export interface SyncRecord {
  ok: boolean;
  at: string;
  reason: SyncFailureReason | null;
}

export function isSyncStale(record: Pick<SyncRecord, "at"> | null, now: Date): boolean {
  if (record === null) return true;
  const at = Date.parse(record.at);
  if (!Number.isFinite(at)) return true;
  return now.getTime() - at >= AUTO_SYNC_STALE_MS;
}

export function anySyncStale(records: ReadonlyArray<Pick<SyncRecord, "at"> | null>, now: Date): boolean {
  return records.some((record) => isSyncStale(record, now));
}

/** Un gateway está disponible si está online y su último latido es reciente. */
export function gatewayIsOnline(gateway: { status: string; lastHeartbeatAt: Date | null }, now: Date): boolean {
  if (gateway.status !== "online" || gateway.lastHeartbeatAt === null) return false;
  return now.getTime() - gateway.lastHeartbeatAt.getTime() <= GATEWAY_FRESH_MS;
}

/** Minutos enteros transcurridos desde `at`, con mínimo 0. */
export function minutesSince(at: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - Date.parse(at)) / 60_000));
}
