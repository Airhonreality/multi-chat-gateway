import type { Clock, DataSourcePort, Result } from "@agency/core";
import { ok } from "@agency/core";
import type { SourceRecord, SourceSchema } from "@agency/contracts";
import { CATALOG } from "./fixtures";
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
