import type { DataSourcePort } from "@agency/core";
import { ok, Result } from "@agency/core";
import type { SourceRecord, SourceSchema } from "@agency/contracts";
import { CATALOG } from "./fixtures";

/**
 * DataSourcePort simulado para modo mock.
 * Devuelve productos del catálogo de fixtures como registros de fuente.
 */
export class SimulatedDataSource implements DataSourcePort {
  private records: SourceRecord[] = [];

  constructor() {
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
      sourceUpdatedAt: item.sourceUpdatedAt ? item.sourceUpdatedAt.toISOString() : new Date().toISOString(),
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
