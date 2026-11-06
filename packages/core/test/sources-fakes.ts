import type {
  CatalogItem,
  Clock,
  DataSourceRecord,
  IdGenerator,
  SourceCatalogPort,
  SourceConnector,
  SourceCursor,
  SourceEvent,
  SourceStore,
  SyncFinish,
} from "../src";

export const ORG = "11111111-1111-4111-8111-111111111111";
export const DS = "5e000000-0000-4000-8000-000000000001";

export class FixedClock implements Clock {
  constructor(private current = new Date("2026-03-01T10:00:00Z")) {}
  now(): Date {
    return new Date(this.current.getTime());
  }
}

let seq = 0;
export class SeqIds implements IdGenerator {
  next(): string {
    seq += 1;
    return `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
  }
}

export function dataSource(over: Partial<DataSourceRecord> = {}): DataSourceRecord {
  return {
    id: DS,
    organizationId: ORG,
    kind: "test_rows",
    name: "Fuente de prueba",
    status: "draft",
    config: {},
    mapping: {
      externalId: "ref",
      name: "nombre",
      price: "precio",
      currency: { value: "EUR" },
      sku: "sku",
      category: "cat",
      unit: "ud",
    },
    cursor: null,
    lastSyncedAt: null,
    ...over,
  };
}

export class MemSourceStore implements SourceStore {
  sources = new Map<string, DataSourceRecord>();
  syncs: Array<{ id: string; mode: string; finish: SyncFinish | null }> = [];
  constructor(initial: DataSourceRecord[] = [dataSource()]) {
    for (const ds of initial) this.sources.set(ds.id, ds);
  }
  async getDataSource(organizationId: string, id: string): Promise<DataSourceRecord | null> {
    const ds = this.sources.get(id);
    return ds && ds.organizationId === organizationId ? { ...ds } : null;
  }
  async saveCursor(_org: string, id: string, cursor: SourceCursor): Promise<void> {
    const ds = this.sources.get(id);
    if (ds) ds.cursor = structuredClone(cursor);
  }
  async setStatus(_org: string, id: string, status: DataSourceRecord["status"], syncedAt: Date | null): Promise<void> {
    const ds = this.sources.get(id);
    if (ds) {
      ds.status = status;
      if (syncedAt) ds.lastSyncedAt = syncedAt;
    }
  }
  async startSync(_org: string, _dsId: string, mode: "full" | "incremental"): Promise<string> {
    const id = `sync-${this.syncs.length + 1}`;
    this.syncs.push({ id, mode, finish: null });
    return id;
  }
  async finishSync(syncId: string, finish: SyncFinish): Promise<void> {
    const s = this.syncs.find((x) => x.id === syncId);
    if (s) s.finish = finish;
  }
}

export class MemSourceCatalog implements SourceCatalogPort {
  items = new Map<string, CatalogItem>();
  private claims = new Map<string, Map<string, number>>();

  private byExternal(dsId: string, externalId: string): CatalogItem | undefined {
    return [...this.items.values()].find((i) => i.dataSourceId === dsId && i.externalId === externalId);
  }
  async findByExternalId(organizationId: string, dsId: string, externalId: string): Promise<CatalogItem | null> {
    const item = this.byExternal(dsId, externalId);
    return item && item.organizationId === organizationId ? { ...item } : null;
  }
  async claim(dsId: string, passId: string, externalId: string, rowNumber: number): Promise<boolean> {
    const key = `${dsId}|${passId}`;
    const map = this.claims.get(key) ?? new Map<string, number>();
    this.claims.set(key, map);
    const previous = map.get(externalId);
    if (previous !== undefined && previous !== rowNumber) return false;
    map.set(externalId, rowNumber);
    return true;
  }
  async upsert(item: Omit<CatalogItem, "updatedAt">): Promise<void> {
    this.items.set(item.id, { ...item, updatedAt: new Date("2026-03-01T10:00:00Z") });
  }
  async listUnclaimed(organizationId: string, dsId: string, passId: string): Promise<CatalogItem[]> {
    const claimed = this.claims.get(`${dsId}|${passId}`) ?? new Map<string, number>();
    return [...this.items.values()].filter(
      (i) => i.organizationId === organizationId && i.dataSourceId === dsId && !claimed.has(i.externalId),
    );
  }
}

export interface RawRow {
  ref: string | null;
  nombre?: string | null;
  precio?: string | number | null;
  sku?: string;
  cat?: string;
  ud?: string;
  updated?: string;
}

/**
 * Conector de prueba: sirve filas en lotes de `batchSize`, honra la reanudación (offset) y el
 * filtro incremental, y puede fallar una vez al llegar a `failAtIndex` (fallo fatal, reanudable).
 */
export class ArrayConnector implements SourceConnector {
  readonly kind = "test_rows";
  rows: RawRow[] = [];
  batchSize = 2;
  failAtIndex: number | null = null;
  pulls: SourceCursor[] = [];

  async introspect(): Promise<{ ok: true; value: unknown }> {
    return { ok: true, value: {} };
  }
  async healthcheck(): Promise<{ ok: true; value: true }> {
    return { ok: true, value: true };
  }
  async *pull(_config: unknown, cursor: SourceCursor | null): AsyncIterable<SourceEvent> {
    const effective: SourceCursor = cursor ?? {
      version: 1,
      mode: "full",
      passId: null,
      position: { offset: 0, pageToken: null },
      filterFrom: null,
      maxSeen: null,
    };
    this.pulls.push(effective);
    const start = effective.position.offset;
    for (let i = start; i < this.rows.length; i++) {
      if (this.failAtIndex === i) {
        this.failAtIndex = null;
        throw Object.assign(new Error("conexión interrumpida"), { code: "NETWORK", retryable: true });
      }
      const row = this.rows[i]!;
      const rowNumber = i + 1;
      const updated = row.updated ?? null;
      if (effective.mode === "incremental" && effective.filterFrom !== null && updated !== null &&
          Date.parse(updated) <= Date.parse(effective.filterFrom)) {
        yield { kind: "skip", rowNumber, raw: { ...row } };
      } else {
        yield { kind: "row", rowNumber, raw: { ...row }, sourceUpdatedAt: updated };
      }
      if ((i + 1) % this.batchSize === 0 || i + 1 === this.rows.length) {
        yield { kind: "batch", position: { offset: i + 1, pageToken: null } };
      }
    }
  }
}
