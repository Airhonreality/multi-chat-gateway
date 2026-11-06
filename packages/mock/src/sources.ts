import {
  REFERENCE_PRICING_POLICY,
  runSourceSync,
  searchStructured,
  ok,
  type CatalogFilters,
  type CatalogItem,
  type CatalogRepository,
  type Clock,
  type CatalogSearchResult,
  type DataSourceRecord,
  type DataSourcePort,
  type IdGenerator,
  type PricingPolicy,
  type Result,
  type RunSourceSyncDeps,
  type SourceCatalogPort,
  type SourceConnector,
  type SourceCursor,
  type SourceStore,
  type SyncFinish,
  type SyncSummary,
  type SourceSyncError,
} from "@agency/core";
import type { SourceRecord, SourceSchema } from "@agency/contracts";
import {
  ACABADOS_JSON,
  ACABADOS_JSON_FILE,
  ACABADOS_MAPPING,
  FileCatalogConnector,
  HashingVectorIndex,
  MUEBLES_CSV,
  MUEBLES_CSV_FILE,
  MUEBLES_MAPPING,
  PROVEEDOR_MAPPING,
  PROVEEDOR_RECORDS,
  PROVEEDOR_UPDATED_AT_FIELD,
  RestApiConnector,
  createSimulatedRestApi,
  type SimulatedRestApi,
  type SimulatedRestOptions,
} from "@agency/sources";
import { CATALOG, ORG_CARPINTERIA } from "./fixtures";
import { ControllableClock } from "./clock";
import { STALE_SOURCE_AGE_DAYS } from "./scenarios";
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SimulatedDataSourceOptions {
  clock?: Clock;
  /** Si true, cada registro lleva sourceUpdatedAt de hace STALE_SOURCE_AGE_DAYS días. */
  stale?: boolean;
}

/**
 * DataSourcePort simulado para modo mock.
 * Devuelve productos del catálogo de fixtures como registros de fuente.
 * La marca de antigüedad es `sourceUpdatedAt`; los consumidores comparan con
 * `isStaleSource` (scenarios.ts) usando el mismo reloj.
 */
export class SimulatedDataSource implements DataSourcePort {
  private records: SourceRecord[];

  constructor(options: SimulatedDataSourceOptions = {}) {
    const clock = options.clock ?? new ControllableClock();
    const staleAt = new Date(clock.now().getTime() - STALE_SOURCE_AGE_DAYS * DAY_MS);

    this.records = CATALOG.map((item) => ({
      externalId: item.externalId,
      fields: {
        sku: item.sku,
        name: item.name,
        description: item.description,
        category: item.category,
        unit: item.unit,
        price: item.priceMinor?.toString(),
        currency: item.currency,
        status: item.status,
      },
      sourceUpdatedAt: options.stale
        ? staleAt.toISOString()
        : (item.sourceUpdatedAt ?? clock.now()).toISOString(),
    }));
  }

  async introspect(_config: unknown): Promise<Result<SourceSchema, { code: string; message: string }>> {
    return ok({
      kind: "csv_upload",
      detectedFields: [
        { name: "sku", type: "string", example: "SKU-0001" },
        { name: "name", type: "string", example: "Mesa 1" },
        { name: "price", type: "number", example: 20000 },
        { name: "currency", type: "string", example: "EUR" },
      ],
    });
  }

  async *pull(
    _config: unknown,
    _cursor: unknown | null,
  ): AsyncIterable<SourceRecord> {
    for (const record of this.records) {
      yield record;
    }
  }

  async healthcheck(_config: unknown): Promise<Result<true, { code: string; message: string }>> {
    return ok(true);
  }
}

/* ------------------------------------------------------------------ */
/*  E10: fuentes de fixture, sincronización y búsqueda en el mock       */
/* ------------------------------------------------------------------ */

/** Anfitrión mínimo: el contenedor mock cumple esta forma. Evita importar el contenedor (ciclo). */
export interface SourceHost {
  catalog: CatalogRepository;
  ids: IdGenerator;
  clock: Clock;
}

export const SOURCE_IDS = {
  muebles: "5e000000-0000-4000-8000-000000000001",
  acabados: "5e000000-0000-4000-8000-000000000002",
  proveedor: "5e000000-0000-4000-8000-000000000003",
} as const;

export const MOCK_REST_BASE_URL = "https://api.proveedor.example";

/** Almacén de fuentes en memoria. Un adaptador real lo implementa sobre data_sources y data_source_syncs. */
export class MemorySourceStore implements SourceStore {
  readonly sources = new Map<string, DataSourceRecord>();
  readonly syncs: Array<{ id: string; dataSourceId: string; mode: "full" | "incremental"; finish: SyncFinish | null }> = [];

  constructor(initial: DataSourceRecord[]) {
    for (const ds of initial) this.sources.set(ds.id, { ...ds });
  }

  async getDataSource(organizationId: string, id: string): Promise<DataSourceRecord | null> {
    const ds = this.sources.get(id);
    return ds && ds.organizationId === organizationId ? structuredClone(ds) : null;
  }

  async saveCursor(_organizationId: string, id: string, cursor: SourceCursor): Promise<void> {
    const ds = this.sources.get(id);
    if (ds) ds.cursor = structuredClone(cursor);
  }

  async setStatus(_organizationId: string, id: string, status: DataSourceRecord["status"], syncedAt: Date | null): Promise<void> {
    const ds = this.sources.get(id);
    if (!ds) return;
    ds.status = status;
    if (syncedAt !== null) ds.lastSyncedAt = syncedAt;
  }

  async startSync(_organizationId: string, dataSourceId: string, mode: "full" | "incremental"): Promise<string> {
    const id = `sync-${this.syncs.length + 1}`;
    this.syncs.push({ id, dataSourceId, mode, finish: null });
    return id;
  }

  async finishSync(syncId: string, finish: SyncFinish): Promise<void> {
    const sync = this.syncs.find((x) => x.id === syncId);
    if (sync) sync.finish = finish;
  }
}

/**
 * Catálogo de sincronización sobre el repositorio del contenedor. Las lecturas por identificador
 * externo usan un índice propio que se actualiza al escribir; la enumeración usa `search` con
 * consulta vacía, que el repositorio mock devuelve completa para la organización.
 */
export class MockSourceCatalog implements SourceCatalogPort {
  private readonly index = new Map<string, Map<string, string>>();
  private readonly claims = new Map<string, Map<string, number>>();

  constructor(private readonly catalog: CatalogRepository) {}

  async findByExternalId(organizationId: string, dataSourceId: string, externalId: string): Promise<CatalogItem | null> {
    const id = this.index.get(dataSourceId)?.get(externalId);
    if (id === undefined) return null;
    return this.catalog.getById(id, organizationId);
  }

  async claim(dataSourceId: string, passId: string, externalId: string, rowNumber: number): Promise<boolean> {
    const key = `${dataSourceId}|${passId}`;
    const map = this.claims.get(key) ?? new Map<string, number>();
    this.claims.set(key, map);
    const previous = map.get(externalId);
    if (previous !== undefined && previous !== rowNumber) return false;
    map.set(externalId, rowNumber);
    return true;
  }

  async upsert(item: Omit<CatalogItem, "updatedAt">): Promise<void> {
    if (item.dataSourceId !== null) {
      const ids = this.index.get(item.dataSourceId) ?? new Map<string, string>();
      ids.set(item.externalId, item.id);
      this.index.set(item.dataSourceId, ids);
    }
    await this.catalog.upsert(item);
  }

  async listUnclaimed(organizationId: string, dataSourceId: string, passId: string): Promise<CatalogItem[]> {
    const claimed = this.claims.get(`${dataSourceId}|${passId}`) ?? new Map<string, number>();
    const all = await this.catalog.search(organizationId, "", Number.MAX_SAFE_INTEGER);
    return all.filter((i) => i.dataSourceId === dataSourceId && !claimed.has(i.externalId));
  }
}

export interface MockSourceRuntime {
  store: MemorySourceStore;
  catalog: MockSourceCatalog;
  connectors: Record<string, SourceConnector>;
  /** Contenido de los archivos de fixture. Las pruebas lo cambian para simular la fuente. */
  files: Map<string, string>;
  /** Registros de la API simulada. Las pruebas los cambian para simular la fuente. */
  restRecords: Array<Record<string, unknown>>;
  rest: SimulatedRestApi;
  /** Opciones vivas del simulador: `failOnCall` puede ampliarse en una prueba. */
  restOptions: SimulatedRestOptions & { failOnCall: Array<{ call: number; status: number }> };
  vectorIndex: HashingVectorIndex;
  pricing: PricingPolicy;
}

function fixtureSources(): DataSourceRecord[] {
  const base = { organizationId: ORG_CARPINTERIA.id, status: "draft" as const, cursor: null, lastSyncedAt: null };
  return [
    {
      ...base,
      id: SOURCE_IDS.muebles,
      kind: "csv_upload",
      name: "Muebles (CSV)",
      config: { kind: "csv_upload", format: "csv", fileRef: MUEBLES_CSV_FILE, updatedAtField: "actualizado", batchSize: 4 },
      mapping: MUEBLES_MAPPING,
    },
    {
      ...base,
      id: SOURCE_IDS.acabados,
      kind: "csv_upload",
      name: "Acabados (JSON)",
      config: { kind: "csv_upload", format: "json", fileRef: ACABADOS_JSON_FILE, updatedAtField: "actualizado", batchSize: 2 },
      mapping: ACABADOS_MAPPING,
    },
    {
      ...base,
      id: SOURCE_IDS.proveedor,
      kind: "rest_api",
      name: "Proveedor (API REST)",
      config: {
        kind: "rest_api",
        baseUrl: MOCK_REST_BASE_URL,
        path: "/v1/productos",
        pageSize: 2,
        updatedAtField: PROVEEDOR_UPDATED_AT_FIELD,
      },
      mapping: PROVEEDOR_MAPPING,
    },
  ];
}

const runtimes = new WeakMap<SourceHost, MockSourceRuntime>();

/** Runtime de fuentes de un contenedor: se crea una vez, con los fixtures de fuente. */
export function sourceRuntimeOf(host: SourceHost): MockSourceRuntime {
  const existing = runtimes.get(host);
  if (existing) return existing;
  const files = new Map<string, string>([
    [MUEBLES_CSV_FILE, MUEBLES_CSV],
    [ACABADOS_JSON_FILE, ACABADOS_JSON],
  ]);
  const restRecords = PROVEEDOR_RECORDS.map((r: Record<string, unknown>) => ({ ...r }));
  const restOptions = { records: restRecords, updatedAtField: PROVEEDOR_UPDATED_AT_FIELD, failOnCall: [] as Array<{ call: number; status: number }> };
  const rest = createSimulatedRestApi(restOptions);
  const fileReader = {
    readText: async (ref: string): Promise<string> => {
      const text = files.get(ref);
      if (text === undefined) throw new Error(`archivo ${ref} no disponible`);
      return text;
    },
  };
  const runtime: MockSourceRuntime = {
    store: new MemorySourceStore(fixtureSources()),
    catalog: new MockSourceCatalog(host.catalog),
    connectors: {
      csv_upload: new FileCatalogConnector(fileReader),
      rest_api: new RestApiConnector({ fetch: rest.fetch }),
    },
    files,
    restRecords,
    rest,
    restOptions,
    vectorIndex: new HashingVectorIndex(),
    pricing: REFERENCE_PRICING_POLICY,
  };
  runtimes.set(host, runtime);
  return runtime;
}

export interface RunMockSourceSyncInput {
  sourceId: string;
  forceFull?: boolean;
}

/**
 * Sincronización de una fuente de fixture: la función que llama source-sync de Inngest en modo
 * mock. Usa el caso de uso de core con los puertos del contenedor.
 */
export async function runMockSourceSync(
  host: SourceHost,
  input: RunMockSourceSyncInput,
): Promise<Result<SyncSummary, SourceSyncError>> {
  const runtime = sourceRuntimeOf(host);
  const deps: RunSourceSyncDeps = {
    store: runtime.store,
    catalog: runtime.catalog,
    connectors: runtime.connectors,
    clock: host.clock,
    ids: host.ids,
  };
  return runSourceSync(
    { organizationId: ORG_CARPINTERIA.id, dataSourceId: input.sourceId, ...(input.forceFull ? { forceFull: true } : {}) },
    deps,
  );
}

/** Búsqueda estructurada sobre el catálogo de la organización de fixtures. */
export async function searchMockCatalog(host: SourceHost, filters: CatalogFilters): Promise<CatalogSearchResult> {
  const items = await host.catalog.search(ORG_CARPINTERIA.id, "", Number.MAX_SAFE_INTEGER);
  return searchStructured(items, filters);
}

/** Reindexa en el índice vectorial los ítems activos del catálogo (nombre, SKU, descripción y categoría). */
export async function reindexMockCatalog(host: SourceHost): Promise<number> {
  const runtime = sourceRuntimeOf(host);
  const items = await host.catalog.search(ORG_CARPINTERIA.id, "", Number.MAX_SAFE_INTEGER);
  let count = 0;
  for (const item of items) {
    if (item.status !== "active") {
      await runtime.vectorIndex.remove(item.id);
      continue;
    }
    await runtime.vectorIndex.upsert(item.id, [item.name, item.sku, item.description, item.category].filter(Boolean).join(" "));
    count++;
  }
  return count;
}
