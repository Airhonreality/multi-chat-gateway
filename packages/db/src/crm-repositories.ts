import { and, asc, count, desc, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import type {
  AuditEntry,
  AuditRepository,
  Contact,
  ContactSearchHit,
  ContactSearchQuery,
  CrmContactRepository,
  Note,
  NoteRepository,
  Segment,
  SegmentFilter,
  SegmentRepository,
  StageChangeCommand,
  StageChangeRepository,
} from "@agency/core";
import { type Db, withTenant } from "./connection";
import * as schema from "./schema";

/*
 * Repositorios del CRM (puertos de packages/core/src/crm/ports.ts). Todos van dentro de
 * `withTenant`: RLS aplica al rol de aplicación. La auditoría de un cambio de etapa se escribe en
 * la misma transacción que la fila cambiada (StageChangeRepository.applyStageChange).
 */

type ContactRow = typeof schema.contacts.$inferSelect;
type NoteRow = typeof schema.notes.$inferSelect;
type AuditRow = typeof schema.auditLog.$inferSelect;
type SegmentRow = typeof schema.segments.$inferSelect;

/** Orden de código (bytes UTF-8), el mismo que el de las comparaciones en memoria. */
const byNameAsc = sql`${schema.contacts.displayName} collate "C"`;

function contactSegmentValue(segment: string): ContactRow["segment"] {
  return segment as ContactRow["segment"];
}

/** Condiciones SQL de un filtro de segmento. Debe coincidir con matchesSegmentFilter (core). */
function filterCondition(filter: SegmentFilter, organizationId: string): SQL | undefined {
  const c = schema.contacts;
  const st = schema.pipelineStages;
  const conds: SQL[] = [];
  if (filter.stageKinds && filter.stageKinds.length > 0) {
    const kinds = sql.join(filter.stageKinds.map((k) => sql`${k}`), sql`, `);
    conds.push(sql`${c.stageId} in (select ${st.id} from ${st} where ${st.organizationId} = ${organizationId} and ${st.kind} in (${kinds}))`);
  }
  if (filter.tagsAll && filter.tagsAll.length > 0) {
    const tags = sql.join(filter.tagsAll.map((t) => sql`${t}`), sql`, `);
    conds.push(sql`${c.tags} @> ARRAY[${tags}]::text[]`);
  }
  if (filter.segments && filter.segments.length > 0) {
    const segs = sql.join(filter.segments.map((s) => sql`${s}`), sql`, `);
    conds.push(sql`${c.segment} in (${segs})`);
  }
  if (filter.ownerMembershipId !== undefined) {
    conds.push(eq(c.ownerMembershipId, filter.ownerMembershipId));
  }
  return conds.length > 0 ? and(...conds) : undefined;
}

function mapContact(row: ContactRow): Contact {
  return {
    id: row.id,
    organizationId: row.organizationId,
    displayName: row.displayName,
    phoneE164: row.phoneE164,
    email: row.email,
    tags: row.tags,
    stageId: row.stageId,
    projectId: row.projectId,
    segment: row.segment,
    notesPinned: row.notesPinned,
    ownerMembershipId: row.ownerMembershipId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class DrizzleCrmContactRepository implements CrmContactRepository {
  constructor(private readonly db: Db) {}

  async setTags(organizationId: string, contactId: string, tags: string[]): Promise<boolean> {
    return withTenant(this.db, organizationId, async (tx) => {
      const c = schema.contacts;
      const [row] = await tx
        .update(c)
        .set({ tags, updatedAt: new Date() })
        .where(and(eq(c.id, contactId), eq(c.organizationId, organizationId)))
        .returning({ id: c.id });
      if (!row) return false;
      // Catálogo de etiquetas (contact_tags) como espejo normalizado de contacts.tags.
      await tx.delete(schema.contactTags).where(eq(schema.contactTags.contactId, contactId));
      for (const name of tags) {
        await tx
          .insert(schema.tags)
          .values({ organizationId, name })
          .onConflictDoNothing({ target: [schema.tags.organizationId, schema.tags.name] });
        const [tag] = await tx
          .select({ id: schema.tags.id })
          .from(schema.tags)
          .where(and(eq(schema.tags.organizationId, organizationId), eq(schema.tags.name, name)));
        if (tag) {
          await tx.insert(schema.contactTags).values({ contactId, tagId: tag.id }).onConflictDoNothing();
        }
      }
      return true;
    });
  }

  async setOwner(organizationId: string, contactId: string, membershipId: string | null): Promise<boolean> {
    return withTenant(this.db, organizationId, async (tx) => {
      const c = schema.contacts;
      const rows = await tx
        .update(c)
        .set({ ownerMembershipId: membershipId, updatedAt: new Date() })
        .where(and(eq(c.id, contactId), eq(c.organizationId, organizationId)))
        .returning({ id: c.id });
      return rows.length > 0;
    });
  }

  async search(organizationId: string, query: ContactSearchQuery): Promise<ContactSearchHit[]> {
    const c = schema.contacts;
    const st = schema.pipelineStages;
    const text = sql<string>`${query.text}::text`;
    const name = sql`lower(${c.displayName})`;
    const digits = query.text.replace(/\D/g, "");
    const phoneMatch = digits.length >= 3
      ? sql`strpos(regexp_replace(coalesce(${c.phoneE164}, ''), '[^0-9]', '', 'g'), ${digits}::text) > 0`
      : sql`false`;
    const score = sql<number>`case when ${name} = ${text} then 3 when left(${name}, length(${text})) = ${text} then 2 else 1 end`;
    const match = or(
      sql`strpos(${name}, ${text}) > 0`,
      phoneMatch,
      sql`${c.tags} @> ARRAY[${text}]::text[]`,
      sql`strpos(lower(${st.name}), ${text}) > 0`,
    );
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select({
          contactId: c.id,
          displayName: c.displayName,
          phoneE164: c.phoneE164,
          segment: c.segment,
          stageId: c.stageId,
          stageName: st.name,
          stageKind: st.kind,
          score,
        })
        .from(c)
        .leftJoin(st, and(eq(st.id, c.stageId), eq(st.organizationId, organizationId)))
        .where(and(eq(c.organizationId, organizationId), match))
        .orderBy(desc(score), asc(byNameAsc), asc(c.id))
        .limit(query.limit);
      return rows.map((r) => ({
        contactId: r.contactId,
        displayName: r.displayName,
        phoneE164: r.phoneE164,
        segment: r.segment,
        stageId: r.stageId,
        stageName: r.stageName,
        stageKind: r.stageKind,
        score: Number(r.score),
      }));
    });
  }

  async countMatching(organizationId: string, filter: SegmentFilter): Promise<number> {
    const c = schema.contacts;
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select({ n: count() })
        .from(c)
        .where(and(eq(c.organizationId, organizationId), filterCondition(filter, organizationId)));
      return Number(row?.n ?? 0);
    });
  }

  async listMatching(organizationId: string, filter: SegmentFilter, limit: number): Promise<Contact[]> {
    const c = schema.contacts;
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(c)
        .where(and(eq(c.organizationId, organizationId), filterCondition(filter, organizationId)))
        .orderBy(asc(byNameAsc), asc(c.id))
        .limit(limit);
      return rows.map(mapContact);
    });
  }
}

export class DrizzleStageChangeRepository implements StageChangeRepository {
  constructor(private readonly db: Db) {}

  async applyStageChange(change: StageChangeCommand): Promise<boolean> {
    return withTenant(this.db, change.organizationId, async (tx) => {
      const expected = change.expectedStageId;
      if (change.target.kind === "contact") {
        const c = schema.contacts;
        const stageCond = expected === null ? isNull(c.stageId) : eq(c.stageId, expected);
        const rows = await tx
          .update(c)
          .set({
            stageId: change.nextStageId,
            ...(change.nextSegment ? { segment: contactSegmentValue(change.nextSegment) } : {}),
            updatedAt: change.at,
          })
          .where(and(eq(c.id, change.target.contactId), eq(c.organizationId, change.organizationId), stageCond))
          .returning({ id: c.id });
        if (rows.length === 0) return false;
      } else {
        const p = schema.projects;
        const stageCond = expected === null ? isNull(p.stageId) : eq(p.stageId, expected);
        const rows = await tx
          .update(p)
          .set({ stageId: change.nextStageId, updatedAt: change.at })
          .where(and(eq(p.id, change.target.projectId), eq(p.organizationId, change.organizationId), stageCond))
          .returning({ id: p.id });
        if (rows.length === 0) return false;
      }
      await tx.insert(schema.auditLog).values(toAuditValues(change.audit));
      return true;
    });
  }
}

function toAuditValues(entry: AuditEntry): typeof schema.auditLog.$inferInsert {
  return {
    id: entry.id,
    organizationId: entry.organizationId,
    actorType: entry.actorType,
    actorId: entry.actorId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    before: entry.before,
    after: entry.after,
    correlationId: entry.correlationId,
    occurredAt: entry.occurredAt,
  };
}

function mapAudit(row: AuditRow): AuditEntry {
  return {
    id: row.id,
    organizationId: row.organizationId,
    actorType: row.actorType,
    actorId: row.actorId,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    before: row.before,
    after: row.after,
    correlationId: row.correlationId,
    occurredAt: row.occurredAt,
  };
}

export class DrizzleAuditRepository implements AuditRepository {
  constructor(private readonly db: Db) {}

  async append(entry: AuditEntry): Promise<void> {
    await withTenant(this.db, entry.organizationId, (tx) => tx.insert(schema.auditLog).values(toAuditValues(entry)));
  }

  async listByEntity(organizationId: string, entityType: string, entityId: string): Promise<AuditEntry[]> {
    const a = schema.auditLog;
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(a)
        .where(and(eq(a.organizationId, organizationId), eq(a.entityType, entityType), eq(a.entityId, entityId)))
        .orderBy(desc(a.occurredAt), desc(a.id));
      return rows.map(mapAudit);
    });
  }
}

function mapNote(row: NoteRow): Note {
  return {
    id: row.id,
    organizationId: row.organizationId,
    contactId: row.contactId,
    conversationId: row.conversationId,
    authorMembershipId: row.authorMembershipId,
    body: row.body,
    createdAt: row.createdAt,
  };
}

export class DrizzleNoteRepository implements NoteRepository {
  constructor(private readonly db: Db) {}

  async add(note: Note): Promise<void> {
    await withTenant(this.db, note.organizationId, (tx) =>
      tx.insert(schema.notes).values({
        id: note.id,
        organizationId: note.organizationId,
        contactId: note.contactId,
        conversationId: note.conversationId,
        authorMembershipId: note.authorMembershipId,
        body: note.body,
        createdAt: note.createdAt,
      }),
    );
  }

  async listByContact(organizationId: string, contactId: string, limit: number): Promise<Note[]> {
    const n = schema.notes;
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(n)
        .where(and(eq(n.organizationId, organizationId), eq(n.contactId, contactId)))
        .orderBy(desc(n.createdAt), desc(n.id))
        .limit(limit);
      return rows.map(mapNote);
    });
  }
}

function mapSegment(row: SegmentRow): Segment {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    filter: row.filter as SegmentFilter,
    memberCount: row.memberCount,
    computedAt: row.computedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class DrizzleSegmentRepository implements SegmentRepository {
  constructor(private readonly db: Db) {}

  async list(organizationId: string): Promise<Segment[]> {
    const s = schema.segments;
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(s)
        .where(eq(s.organizationId, organizationId))
        .orderBy(asc(sql`${s.name} collate "C"`), asc(s.id));
      return rows.map(mapSegment);
    });
  }

  async findById(id: string, organizationId: string): Promise<Segment | null> {
    const s = schema.segments;
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(s)
        .where(and(eq(s.id, id), eq(s.organizationId, organizationId)));
      return row ? mapSegment(row) : null;
    });
  }

  async save(segment: Segment): Promise<void> {
    const values = {
      id: segment.id,
      organizationId: segment.organizationId,
      name: segment.name,
      filter: segment.filter as Record<string, unknown>,
      memberCount: segment.memberCount,
      computedAt: segment.computedAt,
    };
    await withTenant(this.db, segment.organizationId, (tx) =>
      tx
        .insert(schema.segments)
        .values(values)
        .onConflictDoUpdate({
          target: schema.segments.id,
          set: { name: values.name, filter: values.filter, memberCount: values.memberCount, computedAt: values.computedAt, updatedAt: new Date() },
        }),
    );
  }

  async saveCount(id: string, organizationId: string, memberCount: number, computedAt: Date): Promise<void> {
    const s = schema.segments;
    await withTenant(this.db, organizationId, (tx) =>
      tx
        .update(s)
        .set({ memberCount, computedAt })
        .where(and(eq(s.id, id), eq(s.organizationId, organizationId))),
    );
  }
}

/** Repositorios CRM Drizzle. Se componen en createRepositories (repositories.ts). */
export function createCrmRepositories(db: Db) {
  return {
    crmContacts: new DrizzleCrmContactRepository(db),
    crmStages: new DrizzleStageChangeRepository(db),
    notes: new DrizzleNoteRepository(db),
    audit: new DrizzleAuditRepository(db),
    segments: new DrizzleSegmentRepository(db),
  };
}

