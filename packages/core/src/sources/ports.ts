import type { CatalogItem } from "../domain";
import type { DataSourcePort, Result } from "../ports";

/**
 * Puertos del módulo de fuentes (E10). Los conectores viven fuera de core (packages/sources)
 * y los repositorios en adaptadores (packages/mock; packages/db en E11). Core solo ve interfaces.
 */

/** Posición reanudable dentro de una pasada. Su significado lo define cada conector. */
export interface SourcePosition {
  /** Filas brutas ya consumidas en la pasada (incluidas las omitidas). */
  offset: number;
  /** Token de página para APIs paginadas por cursor; null en archivos. */
  pageToken: string | null;
}

/**
 * Estado de sincronización de una fuente. Se guarda en el lote confirmado, así que un fallo
 * reanuda desde el último lote y no desde el principio.
 * - `full`: pasada completa. Al terminar, los ítems no vistos pasan a `discontinued`.
 * - `incremental`: solo filas con `sourceUpdatedAt > filterFrom`.
 */
export interface SourceCursor {
  version: 1;
  mode: "full" | "incremental";
  passId: string | null;
  position: SourcePosition;
  filterFrom: string | null;
  maxSeen: string | null;
}

export const INITIAL_FULL_CURSOR: SourceCursor = {
  version: 1,
  mode: "full",
  passId: null,
  position: { offset: 0, pageToken: null },
  filterFrom: null,
  maxSeen: null,
};

/** Evento que un conector emite al motor de sincronización. */
export type SourceEvent =
  | { kind: "row"; rowNumber: number; raw: Record<string, unknown>; sourceUpdatedAt: string | null }
  | { kind: "row_error"; rowNumber: number; code: string; message: string }
  | { kind: "skip"; rowNumber: number; raw: Record<string, unknown> }
  | { kind: "batch"; position: SourcePosition };

/**
 * Conector: implementa DataSourcePort (docs/04, 6.3) con `pull` tipado. `cursor` null significa
 * pasada completa desde el principio. Un error lanzado es fatal para la pasada; las filas
 * inválidas nunca se lanzan, se emiten como `row_error`.
 */
export interface SourceConnector extends DataSourcePort {
  pull(config: unknown, cursor: SourceCursor | null): AsyncIterable<SourceEvent>;
}

export interface DataSourceRecord {
  id: string;
  organizationId: string;
  kind: string;
  name: string;
  status: "draft" | "active" | "paused" | "error";
  config: unknown;
  mapping: unknown;
  cursor: SourceCursor | null;
  lastSyncedAt: Date | null;
}

export type SyncStatus = "ok" | "partial" | "error";

export interface SyncRowError {
  rowNumber: number;
  code: string;
  message: string;
}

export interface SyncFinish {
  status: SyncStatus;
  finishedAt: Date;
  recordsUpserted: number;
  recordsDeleted: number;
  errors: SyncRowError[];
}

export interface SourceStore {
  getDataSource(organizationId: string, id: string): Promise<DataSourceRecord | null>;
  saveCursor(organizationId: string, id: string, cursor: SourceCursor): Promise<void>;
  setStatus(organizationId: string, id: string, status: DataSourceRecord["status"], syncedAt: Date | null): Promise<void>;
  startSync(organizationId: string, dataSourceId: string, mode: "full" | "incremental", startedAt: Date): Promise<string>;
  finishSync(syncId: string, finish: SyncFinish): Promise<void>;
}

/** Escritura de catálogo desde sincronizaciones. Un adaptador real la implementa sobre catalog_items. */
export interface SourceCatalogPort {
  findByExternalId(organizationId: string, dataSourceId: string, externalId: string): Promise<CatalogItem | null>;
  /**
   * Reclama `externalId` para la pasada. Devuelve false si otra fila de la misma pasada ya lo
   * reclamó. Reclamar la misma fila otra vez (reanudación tras fallo) devuelve true.
   */
  claim(dataSourceId: string, passId: string, externalId: string, rowNumber: number): Promise<boolean>;
  upsert(item: Omit<CatalogItem, "updatedAt">): Promise<void>;
  /** Ítems de la fuente que la pasada no reclamó. */
  listUnclaimed(organizationId: string, dataSourceId: string, passId: string): Promise<CatalogItem[]>;
}

/** Búsqueda vectorial como puerto. La implementación de embeddings es un adaptador (packages/sources). */
export interface VectorIndexPort {
  upsert(id: string, text: string): Promise<void>;
  remove(id: string): Promise<void>;
  query(text: string, limit: number): Promise<Array<{ id: string; score: number }>>;
}

export interface SourceSyncError {
  code: "NOT_FOUND" | "SOURCE_PAUSED" | "NO_MAPPING" | "CONNECTOR_UNAVAILABLE";
  message: string;
}

export type SourceResult<T> = Result<T, SourceSyncError>;
