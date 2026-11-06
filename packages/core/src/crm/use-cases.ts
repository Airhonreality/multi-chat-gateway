import type { ApplicationPorts, UseCaseResult } from "../application";
import type { Clock, IdGenerator } from "../ports";
import { err, ok } from "../ports";
import {
  CONTACT_SEGMENTS,
  PIPELINE_STAGE_KINDS,
  allowedStageTargets,
  canTransitionStage,
  normalizeSearchText,
  normalizeTag,
  segmentForStageKind,
  type AuditEntry,
  type Contact,
  type ContactSearchHit,
  type ContactSegment,
  type Note,
  type PipelineStage,
  type PipelineStageKind,
  type Project,
  type Segment,
  type SegmentFilter,
} from "../domain";
import type { StageTarget } from "./ports";

/** Reloj e identificadores: inyectados, nunca globales (igual que los casos de mensajería). */
export interface CrmDeps {
  clock: Clock;
  ids: IdGenerator;
}

/** Puertos que usan los casos de uso del CRM. */
export type CrmUseCasePorts = Pick<
  ApplicationPorts,
  "contacts" | "pipelineStages" | "projects" | "crmContacts" | "crmStages" | "notes" | "audit" | "segments"
>;

export const CRM_LIMITS = {
  name: 120,
  tags: 20,
  tagLength: 40,
  noteBody: 4000,
  searchDefault: 20,
  searchMax: 50,
  membersDefault: 50,
  detailNotes: 50,
  detailAudit: 100,
} as const;

const PROJECT_KINDS = ["carpinteria", "fundacion", "otro"] as const;

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

/* ------------------------------------------------------------------ */
/*  Cambio de etapa (contactos y proyectos)                           */
/* ------------------------------------------------------------------ */

export interface MoveStageInput {
  organizationId: string;
  target: StageTarget;
  toStageId: string;
  /** Etapa que vio el operador. Si no coincide con la actual, se rechaza (CONCURRENT_UPDATE). */
  expectedStageId?: string | null;
  actorMembershipId: string | null;
  correlationId?: string | null;
}

export interface MoveStageOutput {
  target: StageTarget;
  fromStageId: string | null;
  toStageId: string;
  fromKind: PipelineStageKind | null;
  toKind: PipelineStageKind;
  /** Segmento de bandeja resultante (solo contactos). */
  segment: ContactSegment | null;
  auditId: string;
}

/**
 * Mueve un contacto o un proyecto a otra etapa. Valida la transición con la máquina de
 * domain.ts, escribe la etapa y la auditoría en una sola operación del repositorio y, después,
 * recalcula los segmentos guardados.
 */
export async function moveStage(
  input: MoveStageInput,
  deps: CrmUseCasePorts & CrmDeps,
): Promise<UseCaseResult<MoveStageOutput>> {
  const org = input.organizationId;
  const stages = await deps.pipelineStages.listByOrganization(org);
  const toStage = stages.find((s) => s.id === input.toStageId);
  if (!toStage) return err({ code: "NOT_FOUND", message: "Etapa no encontrada" });

  let currentStageId: string | null;
  let currentSegment: ContactSegment | null = null;
  let entityType: "contact" | "project";
  let entityId: string;
  if (input.target.kind === "contact") {
    const contact = await deps.contacts.findById(input.target.contactId, org);
    if (!contact) return err({ code: "NOT_FOUND", message: "Contacto no encontrado" });
    currentStageId = contact.stageId;
    currentSegment = contact.segment as ContactSegment;
    entityType = "contact";
    entityId = contact.id;
  } else {
    const projectId = input.target.kind === "project" ? input.target.projectId : "";
    const project = (await deps.projects.listByOrganization(org)).find((p) => p.id === projectId);
    if (!project) return err({ code: "NOT_FOUND", message: "Proyecto no encontrado" });
    currentStageId = project.stageId ?? null;
    entityType = "project";
    entityId = project.id;
  }

  if (input.expectedStageId !== undefined && input.expectedStageId !== currentStageId) {
    return err({
      code: "CONCURRENT_UPDATE",
      message: "La etapa cambió mientras decidías; revisa el estado actual",
    });
  }

  const fromStage: PipelineStage | undefined = currentStageId
    ? stages.find((s) => s.id === currentStageId)
    : undefined;
  const fromKind = fromStage ? (fromStage.kind as PipelineStageKind) : null;
  const toKind = toStage.kind as PipelineStageKind;

  if (currentStageId === toStage.id) {
    return err({ code: "INVALID_TRANSITION", message: "El elemento ya está en esa etapa" });
  }
  if (!canTransitionStage(fromKind, toKind)) {
    const allowed = allowedStageTargets(fromKind)
      .map((kind) => stages.find((s) => s.kind === kind)?.name ?? kind)
      .join(", ");
    return err({
      code: "INVALID_TRANSITION",
      message: `No se puede pasar de ${fromStage?.name ?? "sin etapa"} a ${toStage.name}. Destinos permitidos: ${allowed || "ninguno"}`,
    });
  }

  const nextSegment = input.target.kind === "contact" && currentSegment
    ? segmentForStageKind(toKind, currentSegment)
    : null;
  const now = deps.clock.now();
  const audit: AuditEntry = {
    id: deps.ids.next(),
    organizationId: org,
    actorType: input.actorMembershipId ? "user" : "system",
    actorId: input.actorMembershipId ?? "system",
    action: `${entityType}.stage.changed`,
    entityType,
    entityId,
    before: { stageId: currentStageId, stageKind: fromKind, segment: currentSegment },
    after: { stageId: toStage.id, stageKind: toKind, segment: nextSegment },
    correlationId: input.correlationId ?? null,
    occurredAt: now,
  };

  const applied = await deps.crmStages.applyStageChange({
    organizationId: org,
    target: input.target,
    expectedStageId: currentStageId,
    nextStageId: toStage.id,
    nextSegment,
    audit,
    at: now,
  });
  if (!applied) {
    return err({ code: "CONCURRENT_UPDATE", message: "La etapa cambió mientras decidías; revisa el estado actual" });
  }

  await recalculateSegments(org, deps);
  return ok({
    target: input.target,
    fromStageId: currentStageId,
    toStageId: toStage.id,
    fromKind,
    toKind,
    segment: nextSegment,
    auditId: audit.id,
  });
}

/* ------------------------------------------------------------------ */
/*  Segmentos                                                         */
/* ------------------------------------------------------------------ */

/** Recalcula el recuento de todos los segmentos de la organización. Devuelve los recuentos. */
export async function recalculateSegments(
  organizationId: string,
  deps: Pick<CrmUseCasePorts, "segments" | "crmContacts"> & CrmDeps,
): Promise<Array<{ segmentId: string; memberCount: number }>> {
  const now = deps.clock.now();
  const out: Array<{ segmentId: string; memberCount: number }> = [];
  for (const segment of await deps.segments.list(organizationId)) {
    const memberCount = await deps.crmContacts.countMatching(organizationId, segment.filter);
    await deps.segments.saveCount(segment.id, organizationId, memberCount, now);
    out.push({ segmentId: segment.id, memberCount });
  }
  return out;
}

export interface SaveSegmentInput {
  organizationId: string;
  /** Presente para actualizar; ausente para crear. */
  id?: string | null;
  name: string;
  filter: SegmentFilter;
}

/** Crea o actualiza un segmento guardado y calcula su recuento. */
export async function saveSegment(
  input: SaveSegmentInput,
  deps: CrmUseCasePorts & CrmDeps,
): Promise<UseCaseResult<Segment>> {
  const org = input.organizationId;
  const name = input.name.trim();
  if (name === "" || name.length > CRM_LIMITS.name) {
    return err({ code: "INVALID_INPUT", message: "El nombre del segmento es obligatorio (máximo 120 caracteres)" });
  }
  const filter = normalizeFilter(input.filter);
  if (!filter.ok) return err({ code: "INVALID_INPUT", message: filter.message });

  const existing = input.id ? await deps.segments.findById(input.id, org) : null;
  if (input.id && !existing) return err({ code: "NOT_FOUND", message: "Segmento no encontrado" });
  const duplicate = (await deps.segments.list(org)).find(
    (s) => s.name.toLowerCase() === name.toLowerCase() && s.id !== existing?.id,
  );
  if (duplicate) return err({ code: "INVALID_INPUT", message: "Ya existe un segmento con ese nombre" });

  const now = deps.clock.now();
  const memberCount = await deps.crmContacts.countMatching(org, filter.value);
  const segment: Segment = {
    id: existing?.id ?? deps.ids.next(),
    organizationId: org,
    name,
    filter: filter.value,
    memberCount,
    computedAt: now,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await deps.segments.save(segment);
  return ok(segment);
}

/** Lista los segmentos con recuento actualizado (se recalcula al leer). */
export async function listSegments(
  organizationId: string,
  deps: CrmUseCasePorts & CrmDeps,
): Promise<Segment[]> {
  const counts = new Map(
    (await recalculateSegments(organizationId, deps)).map((c) => [c.segmentId, c.memberCount]),
  );
  return (await deps.segments.list(organizationId)).map((s) => ({
    ...s,
    memberCount: counts.get(s.id) ?? s.memberCount,
    computedAt: deps.clock.now(),
  }));
}

/** Contactos de un segmento guardado. */
export async function listSegmentMembers(
  input: { organizationId: string; segmentId: string; limit?: number },
  deps: CrmUseCasePorts,
): Promise<UseCaseResult<{ segment: Segment; contacts: Contact[] }>> {
  const segment = await deps.segments.findById(input.segmentId, input.organizationId);
  if (!segment) return err({ code: "NOT_FOUND", message: "Segmento no encontrado" });
  const limit = clampLimit(input.limit, CRM_LIMITS.membersDefault, CRM_LIMITS.searchMax * 10);
  const contacts = await deps.crmContacts.listMatching(input.organizationId, segment.filter, limit);
  return ok({ segment, contacts });
}

type FilterCheck = { ok: true; value: SegmentFilter } | { ok: false; message: string };

function normalizeFilter(filter: SegmentFilter): FilterCheck {
  const value: SegmentFilter = {};
  if (filter.stageKinds) {
    const invalid = filter.stageKinds.find((k) => !(PIPELINE_STAGE_KINDS as readonly string[]).includes(k));
    if (invalid) return { ok: false, message: `Tipo de etapa no válido: ${invalid}` };
    value.stageKinds = [...new Set(filter.stageKinds)];
  }
  if (filter.segments) {
    const invalid = filter.segments.find((s) => !(CONTACT_SEGMENTS as readonly string[]).includes(s));
    if (invalid) return { ok: false, message: `Segmento de bandeja no válido: ${invalid}` };
    value.segments = [...new Set(filter.segments)];
  }
  if (filter.tagsAll) {
    const tags = [...new Set(filter.tagsAll.map(normalizeTag).filter((t) => t !== ""))];
    if (tags.length > CRM_LIMITS.tags) return { ok: false, message: "Demasiadas etiquetas en el filtro" };
    if (tags.some((t) => t.length > CRM_LIMITS.tagLength)) {
      return { ok: false, message: "Etiqueta demasiado larga (máximo 40 caracteres)" };
    }
    if (tags.length > 0) value.tagsAll = tags;
  }
  if (filter.ownerMembershipId) value.ownerMembershipId = filter.ownerMembershipId;
  return { ok: true, value };
}

/* ------------------------------------------------------------------ */
/*  Contacto: etiquetas, operador, notas, proyectos                   */
/* ------------------------------------------------------------------ */

/** Reemplaza las etiquetas del contacto (normalizadas, sin duplicados). */
export async function setContactTags(
  input: { organizationId: string; contactId: string; tags: string[] },
  deps: CrmUseCasePorts & CrmDeps,
): Promise<UseCaseResult<{ tags: string[] }>> {
  const tags = [...new Set(input.tags.map(normalizeTag).filter((t) => t !== ""))];
  if (tags.length > CRM_LIMITS.tags) return err({ code: "INVALID_INPUT", message: "Demasiadas etiquetas (máximo 20)" });
  if (tags.some((t) => t.length > CRM_LIMITS.tagLength)) {
    return err({ code: "INVALID_INPUT", message: "Etiqueta demasiado larga (máximo 40 caracteres)" });
  }
  const saved = await deps.crmContacts.setTags(input.organizationId, input.contactId, tags);
  if (!saved) return err({ code: "NOT_FOUND", message: "Contacto no encontrado" });
  await recalculateSegments(input.organizationId, deps);
  return ok({ tags });
}

/** Asigna el contacto a un operador (o lo quita con null). */
export async function assignContactOwner(
  input: { organizationId: string; contactId: string; membershipId: string | null },
  deps: CrmUseCasePorts & CrmDeps,
): Promise<UseCaseResult<{ contactId: string; ownerMembershipId: string | null }>> {
  const saved = await deps.crmContacts.setOwner(input.organizationId, input.contactId, input.membershipId);
  if (!saved) return err({ code: "NOT_FOUND", message: "Contacto no encontrado" });
  await recalculateSegments(input.organizationId, deps);
  return ok({ contactId: input.contactId, ownerMembershipId: input.membershipId });
}

/** Añade una nota interna. Las notas nunca entran al contexto de la IA (docs/02-datos.md, sección 8). */
export async function addContactNote(
  input: { organizationId: string; contactId: string; body: string; authorMembershipId: string | null },
  deps: CrmUseCasePorts & CrmDeps,
): Promise<UseCaseResult<Note>> {
  const body = input.body.trim();
  if (body === "") return err({ code: "EMPTY_BODY", message: "La nota está vacía" });
  if (body.length > CRM_LIMITS.noteBody) return err({ code: "INVALID_INPUT", message: "La nota es demasiado larga" });
  if (!(await deps.contacts.findById(input.contactId, input.organizationId))) {
    return err({ code: "NOT_FOUND", message: "Contacto no encontrado" });
  }
  const note: Note = {
    id: deps.ids.next(),
    organizationId: input.organizationId,
    contactId: input.contactId,
    conversationId: null,
    authorMembershipId: input.authorMembershipId,
    body,
    createdAt: deps.clock.now(),
  };
  await deps.notes.add(note);
  return ok(note);
}

export interface CreateProjectInput {
  organizationId: string;
  contactId: string;
  name: string;
  kind: string;
  /** Etapa inicial del proyecto. Sin etapa, el proyecto queda fuera del pipeline. */
  stageId: string | null;
}

/** Crea un proyecto ligado a un contacto, con su etapa. */
export async function createProject(
  input: CreateProjectInput,
  deps: CrmUseCasePorts & CrmDeps,
): Promise<UseCaseResult<Project>> {
  const name = input.name.trim();
  if (name === "" || name.length > CRM_LIMITS.name) {
    return err({ code: "INVALID_INPUT", message: "El nombre del proyecto es obligatorio (máximo 120 caracteres)" });
  }
  if (!(PROJECT_KINDS as readonly string[]).includes(input.kind)) {
    return err({ code: "INVALID_INPUT", message: `Tipo de proyecto no válido: ${input.kind}` });
  }
  if (!(await deps.contacts.findById(input.contactId, input.organizationId))) {
    return err({ code: "NOT_FOUND", message: "Contacto no encontrado" });
  }
  if (input.stageId) {
    const stage = (await deps.pipelineStages.listByOrganization(input.organizationId)).find(
      (s) => s.id === input.stageId,
    );
    if (!stage) return err({ code: "NOT_FOUND", message: "Etapa no encontrada" });
  }
  const now = deps.clock.now();
  const project: Project = {
    id: deps.ids.next(),
    organizationId: input.organizationId,
    name,
    kind: input.kind,
    status: "planned",
    metadata: {},
    contactId: input.contactId,
    stageId: input.stageId,
    createdAt: now,
    updatedAt: now,
  };
  await deps.projects.save(project);
  return ok(project);
}

/** Ficha del contacto para el panel y las pruebas: etapa, operador, etiquetas, notas y auditoría. */
export async function getContactDetail(
  input: { organizationId: string; contactId: string },
  deps: CrmUseCasePorts,
): Promise<
  UseCaseResult<{ contact: Contact; stage: PipelineStage | null; notes: Note[]; audit: AuditEntry[] }>
> {
  const contact = await deps.contacts.findById(input.contactId, input.organizationId);
  if (!contact) return err({ code: "NOT_FOUND", message: "Contacto no encontrado" });
  const stage = contact.stageId
    ? (await deps.pipelineStages.listByOrganization(input.organizationId)).find((s) => s.id === contact.stageId) ?? null
    : null;
  const notes = await deps.notes.listByContact(input.organizationId, contact.id, CRM_LIMITS.detailNotes);
  const audit = (await deps.audit.listByEntity(input.organizationId, "contact", contact.id)).slice(
    0,
    CRM_LIMITS.detailAudit,
  );
  return ok({ contact, stage, notes, audit });
}

/* ------------------------------------------------------------------ */
/*  Búsqueda global                                                   */
/* ------------------------------------------------------------------ */

export interface SearchContactsOutput {
  hits: ContactSearchHit[];
  stages: PipelineStage[];
}

/**
 * Búsqueda global de contactos por nombre, teléfono, etiqueta o etapa. Texto vacío devuelve
 * ningún resultado. El límite se acota a [1, 50].
 */
export async function searchContacts(
  input: { organizationId: string; query: string; limit?: number },
  deps: CrmUseCasePorts,
): Promise<SearchContactsOutput> {
  const stages = await deps.pipelineStages.listByOrganization(input.organizationId);
  const text = normalizeSearchText(input.query);
  if (text === "") return { hits: [], stages };
  const limit = clampLimit(input.limit, CRM_LIMITS.searchDefault, CRM_LIMITS.searchMax);
  const hits = await deps.crmContacts.search(input.organizationId, { text, limit });
  return { hits, stages };
}
