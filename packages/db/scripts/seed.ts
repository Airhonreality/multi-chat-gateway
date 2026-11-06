// Carga los fixtures de packages/mock en la base real (idempotente).
// La ejecución por línea de comandos está en scripts/run-seed.ts.
//
// Los fixtures del mock usan algunos ids que no son UUID válidos (p. ej. "s0000001-...-s00000000001").
// Se convierten con toUuid, que es determinista: las referencias entre tablas siguen coincidiendo.
import { createHash } from "node:crypto";
import type { Db } from "../src/connection";
import * as schema from "../src/schema";
import {
  ORGS,
  CHANNELS,
  CONTACTS,
  CATALOG,
  PIPELINE_STAGES,
  PROJECTS,
} from "../../mock/src/fixtures";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function toUuid(id: string): string {
  if (UUID_RE.test(id)) return id.toLowerCase();
  const h = createHash("sha256").update(`agency-seed:${id}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const maybe = (id: string | null | undefined): string | null => (id ? toUuid(id) : null);

/**
 * Inserta los fixtures. `ON CONFLICT DO NOTHING` sin destino: una segunda ejecución no
 * duplica filas ni cambia las existentes.
 */
export async function seedFixtures(db: Db): Promise<void> {
  await db
    .insert(schema.organizations)
    .values(ORGS.map((o) => ({
      id: toUuid(o.id),
      name: o.name,
      timezone: o.timezone,
      settings: o.settings,
    })))
    .onConflictDoNothing();

  await db
    .insert(schema.channels)
    .values(CHANNELS.map((c) => ({
      id: toUuid(c.id),
      organizationId: toUuid(c.organizationId),
      provider: c.provider as typeof schema.channels.$inferInsert["provider"],
      displayName: c.displayName,
      externalAccountId: c.externalAccountId,
      status: c.status as typeof schema.channels.$inferInsert["status"],
      capabilities: c.capabilities as Record<string, unknown>,
    })))
    .onConflictDoNothing();

  await db
    .insert(schema.pipelineStages)
    .values(PIPELINE_STAGES.map((s) => ({
      id: toUuid(s.id),
      organizationId: toUuid(s.organizationId),
      name: s.name,
      position: s.position,
      kind: s.kind as typeof schema.pipelineStages.$inferInsert["kind"],
    })))
    .onConflictDoNothing();

  await db
    .insert(schema.projects)
    .values(PROJECTS.map((p) => ({
      id: toUuid(p.id),
      organizationId: toUuid(p.organizationId),
      name: p.name,
      kind: p.kind,
      status: p.status,
      metadata: p.metadata as Record<string, unknown>,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    })))
    .onConflictDoNothing();

  await db
    .insert(schema.contacts)
    .values(CONTACTS.map((c) => ({
      id: toUuid(c.id),
      organizationId: toUuid(c.organizationId),
      displayName: c.displayName,
      phoneE164: c.phoneE164,
      email: c.email,
      tags: c.tags,
      stageId: maybe(c.stageId),
      projectId: maybe(c.projectId),
      segment: c.segment,
      notesPinned: c.notesPinned,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    })))
    .onConflictDoNothing();

  await db
    .insert(schema.catalogItems)
    .values(CATALOG.map((i) => ({
      id: toUuid(i.id),
      organizationId: toUuid(i.organizationId),
      dataSourceId: maybe(i.dataSourceId),
      externalId: i.externalId,
      sku: i.sku,
      name: i.name,
      description: i.description,
      category: i.category,
      unit: i.unit,
      priceMinor: i.priceMinor === null ? null : Number(i.priceMinor),
      currency: i.currency,
      attributes: i.attributes as Record<string, unknown>,
      status: i.status as typeof schema.catalogItems.$inferInsert["status"],
      sourceUpdatedAt: i.sourceUpdatedAt,
      contentHash: i.contentHash,
      updatedAt: i.updatedAt,
    })))
    .onConflictDoNothing();
}
