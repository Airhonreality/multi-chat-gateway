import type {
  AuditEntry,
  Contact,
  ContactSearchHit,
  ContactSegment,
  Note,
  Segment,
  SegmentFilter,
} from "../domain";

/**
 * Puertos del CRM comercial (docs/05-plan-implementacion.md, F5). Viven aparte de los puertos de
 * mensajería para que el módulo CRM se pueda leer y probar por separado. `ApplicationPorts` los
 * incorpora (application.ts).
 */

/** Destino de un cambio de etapa: un contacto (su etapa y segmento) o un proyecto (su etapa). */
export type StageTarget =
  | { kind: "contact"; contactId: string }
  | { kind: "project"; projectId: string };

/**
 * Cambio de etapa completo: la escritura de la fila y el registro de auditoría van en la misma
 * transacción. `expectedStageId` es la etapa que se leyó: si ya no coincide, no se escribe nada.
 */
export interface StageChangeCommand {
  organizationId: string;
  target: StageTarget;
  expectedStageId: string | null;
  nextStageId: string;
  /** Segmento de bandeja resultante (solo contactos). */
  nextSegment: ContactSegment | null;
  audit: AuditEntry;
  at: Date;
}

export interface ContactSearchQuery {
  /** Texto ya normalizado (ver normalizeSearchText). No vacío. */
  text: string;
  limit: number;
}

export interface CrmContactRepository {
  /** Reemplaza las etiquetas (ya normalizadas y sin duplicados). false si el contacto no existe. */
  setTags(organizationId: string, contactId: string, tags: string[]): Promise<boolean>;
  /** Asigna o quita el operador responsable. false si el contacto no existe. */
  setOwner(organizationId: string, contactId: string, membershipId: string | null): Promise<boolean>;
  /** Búsqueda global por nombre, teléfono, etiqueta y etapa. Orden determinista y límite. */
  search(organizationId: string, query: ContactSearchQuery): Promise<ContactSearchHit[]>;
  /** Número de contactos que cumplen el filtro. */
  countMatching(organizationId: string, filter: SegmentFilter): Promise<number>;
  /** Contactos que cumplen el filtro, ordenados por nombre e id. */
  listMatching(organizationId: string, filter: SegmentFilter, limit: number): Promise<Contact[]>;
}

export interface StageChangeRepository {
  /** CAS de etapa + auditoría en una sola transacción. false si la etapa esperada no coincide. */
  applyStageChange(change: StageChangeCommand): Promise<boolean>;
}

export interface NoteRepository {
  add(note: Note): Promise<void>;
  /** Notas del contacto, de la más reciente a la más antigua. */
  listByContact(organizationId: string, contactId: string, limit: number): Promise<Note[]>;
}

export interface AuditRepository {
  append(entry: AuditEntry): Promise<void>;
  /** Auditoría de una entidad, de la más reciente a la más antigua. */
  listByEntity(organizationId: string, entityType: string, entityId: string): Promise<AuditEntry[]>;
}

export interface SegmentRepository {
  /** Segmentos de la organización, ordenados por nombre. */
  list(organizationId: string): Promise<Segment[]>;
  findById(id: string, organizationId: string): Promise<Segment | null>;
  /** Alta o actualización de nombre y filtro. */
  save(segment: Segment): Promise<void>;
  /** Guarda el último recuento calculado. */
  saveCount(id: string, organizationId: string, memberCount: number, computedAt: Date): Promise<void>;
}

export interface CrmPorts {
  crmContacts: CrmContactRepository;
  crmStages: StageChangeRepository;
  notes: NoteRepository;
  audit: AuditRepository;
  segments: SegmentRepository;
}
