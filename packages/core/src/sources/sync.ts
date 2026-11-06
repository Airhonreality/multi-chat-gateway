import type { Clock, IdGenerator } from "../ports";
import { stableHash } from "./hash";
import { externalIdOf, transformRow, validateMapping, type CatalogDraft, type SourceMapping } from "./mapping";
import {
  INITIAL_FULL_CURSOR,
  type DataSourceRecord,
  type SourceCatalogPort,
  type SourceConnector,
  type SourceCursor,
  type SourceResult,
  type SourceStore,
  type SyncRowError,
  type SyncStatus,
} from "./ports";

/**
 * Motor source-sync (docs/04, 6.5). Lee la fuente por lotes, transforma y valida cada fila,
 * escribe solo lo que cambió (huella de contenido) y registra los errores por fila.
 * Una fila inválida no detiene la pasada. Un error del conector sí: la sincronización queda en
 * `error` y reanuda desde el último lote confirmado.
 */

export const MAX_STORED_ROW_ERRORS = 50;

export interface RunSourceSyncInput {
  organizationId: string;
  dataSourceId: string;
  /** Fuerza una pasada completa nueva, aunque haya cursor incremental. */
  forceFull?: boolean;
}

export interface RunSourceSyncDeps {
  store: SourceStore;
  catalog: SourceCatalogPort;
  connectors: Readonly<Record<string, SourceConnector>>;
  clock: Clock;
  ids: IdGenerator;
}

export interface SyncSummary {
  syncId: string;
  dataSourceId: string;
  mode: "full" | "incremental";
  status: SyncStatus;
  /** Filas escritas (alta o cambio). */
  ok: number;
  /** Filas inválidas: registradas con error por fila, la pasada continúa. */
  invalid: number;
  /** Filas sin cambios (huella igual) o no modificadas desde la última sincronización. */
  omitted: number;
  /** Ítems que una pasada completa no encontró en la fuente. */
  discontinued: number;
  errors: SyncRowError[];
  errorsTruncated: boolean;
  fatal: { code: string; message: string; retryable: boolean } | null;
}

interface FatalError {
  code: string;
  message: string;
  retryable: boolean;
}

function fatalOf(error: unknown): FatalError {
  if (error instanceof Error) {
    const e = error as Error & { code?: unknown; retryable?: unknown };
    return {
      code: typeof e.code === "string" ? e.code : "CONNECTOR_FAILED",
      message: e.message,
      retryable: e.retryable === true,
    };
  }
  return { code: "CONNECTOR_FAILED", message: String(error), retryable: false };
}

function draftFields(draft: CatalogDraft): Record<string, unknown> {
  return {
    sku: draft.sku,
    name: draft.name,
    description: draft.description,
    category: draft.category,
    unit: draft.unit,
    priceMinor: draft.priceMinor,
    currency: draft.currency,
    status: draft.status,
    attributes: draft.attributes,
  };
}

function laterOf(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

function startCursor(input: RunSourceSyncInput, record: DataSourceRecord, ids: IdGenerator): SourceCursor {
  const base: SourceCursor =
    input.forceFull || record.cursor === null ? { ...INITIAL_FULL_CURSOR } : { ...record.cursor };
  return { ...base, passId: base.passId ?? ids.next() };
}

export async function runSourceSync(
  input: RunSourceSyncInput,
  deps: RunSourceSyncDeps,
): Promise<SourceResult<SyncSummary>> {
  const record = await deps.store.getDataSource(input.organizationId, input.dataSourceId);
  if (!record) return { ok: false, error: { code: "NOT_FOUND", message: "Fuente no encontrada" } };
  if (record.status === "paused") {
    return { ok: false, error: { code: "SOURCE_PAUSED", message: "La fuente está pausada" } };
  }
  const connector = deps.connectors[record.kind];
  if (!connector) {
    return { ok: false, error: { code: "CONNECTOR_UNAVAILABLE", message: `No hay conector para ${record.kind}` } };
  }
  if (record.mapping === null || record.mapping === undefined) {
    return { ok: false, error: { code: "NO_MAPPING", message: "La fuente no tiene mapeo activado" } };
  }
  const checked = validateMapping(record.mapping);
  if (!checked.ok) return { ok: false, error: { code: "NO_MAPPING", message: checked.message } };
  const mapping: SourceMapping = checked.mapping;

  let cursor = startCursor(input, record, deps.ids);
  const passId = cursor.passId as string;
  const mode = cursor.mode;
  const startedAt = deps.clock.now();
  const syncId = await deps.store.startSync(input.organizationId, record.id, mode, startedAt);

  let ok = 0;
  let invalid = 0;
  let omitted = 0;
  let discontinued = 0;
  let maxSeen = cursor.maxSeen;
  const errors: SyncRowError[] = [];
  let errorsTruncated = false;
  const addError = (rowNumber: number, code: string, message: string): void => {
    invalid++;
    if (errors.length < MAX_STORED_ROW_ERRORS) errors.push({ rowNumber, code, message });
    else errorsTruncated = true;
  };

  let fatal: FatalError | null = null;
  try {
    for await (const event of connector.pull(record.config, cursor)) {
      if (event.kind === "batch") {
        cursor = { ...cursor, position: event.position, maxSeen };
        await deps.store.saveCursor(input.organizationId, record.id, cursor);
        continue;
      }
      if (event.kind === "skip") {
        // Una fila omitida sigue siendo parte de la fuente: reclama su identificador para que un
        // duplicado posterior se detecte también en pasadas incrementales.
        const skippedId = externalIdOf(event.raw, mapping);
        if (skippedId !== null && !(await deps.catalog.claim(record.id, passId, skippedId, event.rowNumber))) {
          addError(event.rowNumber, "DUPLICATE_EXTERNAL_ID", `Identificador "${skippedId}" repetido en la fuente`);
          continue;
        }
        omitted++;
        continue;
      }
      if (event.kind === "row_error") {
        addError(event.rowNumber, event.code, event.message);
        continue;
      }

      // Fila válida en forma o no: se reclama primero para que una fila inválida
      // no haga parecer ausente al ítem existente en la pasada completa.
      const transformed = transformRow(event.raw, mapping);
      const externalId = transformed.ok ? transformed.draft.externalId : transformed.externalId;
      if (externalId !== null) {
        const claimed = await deps.catalog.claim(record.id, passId, externalId, event.rowNumber);
        if (!claimed) {
          addError(event.rowNumber, "DUPLICATE_EXTERNAL_ID", `Identificador "${externalId}" repetido en la fuente`);
          continue;
        }
      }
      maxSeen = laterOf(maxSeen, event.sourceUpdatedAt);
      if (!transformed.ok) {
        const first = transformed.issues[0];
        const message = transformed.issues.map((i) => i.message).join("; ");
        addError(event.rowNumber, first?.code ?? "INVALID_ROW", message);
        continue;
      }

      const draft = transformed.draft;
      const contentHash = stableHash(draftFields(draft));
      const existing = await deps.catalog.findByExternalId(input.organizationId, record.id, draft.externalId);
      if (existing && existing.contentHash === contentHash) {
        omitted++;
        continue;
      }
      await deps.catalog.upsert({
        id: existing?.id ?? deps.ids.next(),
        organizationId: input.organizationId,
        dataSourceId: record.id,
        externalId: draft.externalId,
        sku: draft.sku,
        name: draft.name,
        description: draft.description,
        category: draft.category,
        unit: draft.unit,
        priceMinor: draft.priceMinor,
        currency: draft.currency,
        attributes: draft.attributes,
        status: draft.status,
        sourceUpdatedAt: event.sourceUpdatedAt === null ? null : new Date(event.sourceUpdatedAt),
        contentHash,
      });
      ok++;
    }
  } catch (error) {
    fatal = fatalOf(error);
  }

  const finishedAt = deps.clock.now();
  if (fatal !== null) {
    await deps.store.finishSync(syncId, { status: "error", finishedAt, recordsUpserted: ok, recordsDeleted: 0, errors });
    await deps.store.setStatus(input.organizationId, record.id, "error", record.lastSyncedAt);
    return {
      ok: true,
      value: { syncId, dataSourceId: record.id, mode, status: "error", ok, invalid, omitted, discontinued, errors, errorsTruncated, fatal },
    };
  }

  if (mode === "full") {
    const missing = await deps.catalog.listUnclaimed(input.organizationId, record.id, passId);
    for (const item of missing) {
      if (item.status === "discontinued") continue;
      await deps.catalog.upsert({
        ...item,
        status: "discontinued",
        contentHash: stableHash({
          sku: item.sku,
          name: item.name,
          description: item.description,
          category: item.category,
          unit: item.unit,
          priceMinor: item.priceMinor,
          currency: item.currency,
          status: "discontinued",
          attributes: item.attributes,
        }),
      });
      discontinued++;
    }
  }

  const status: SyncStatus = invalid > 0 ? "partial" : "ok";
  const nextFilter = mode === "full" ? maxSeen : laterOf(cursor.filterFrom, maxSeen);
  const finalCursor: SourceCursor = {
    version: 1,
    mode: "incremental",
    passId: null,
    position: { offset: 0, pageToken: null },
    filterFrom: nextFilter,
    maxSeen: null,
  };
  await deps.store.saveCursor(input.organizationId, record.id, finalCursor);
  await deps.store.finishSync(syncId, { status, finishedAt, recordsUpserted: ok, recordsDeleted: discontinued, errors });
  await deps.store.setStatus(input.organizationId, record.id, "active", finishedAt);

  return {
    ok: true,
    value: { syncId, dataSourceId: record.id, mode, status, ok, invalid, omitted, discontinued, errors, errorsTruncated, fatal: null },
  };
}
