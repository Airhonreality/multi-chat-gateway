/** Tipos del CRM que comparten la paleta, la bandeja y las rutas de la API (sin lógica). */

export type CrmStageKind = "lead" | "quote" | "in_production" | "delivered" | "closed_won" | "closed_lost";

export interface CrmStageOption {
  id: string;
  name: string;
  kind: CrmStageKind;
}

export interface ContactHit {
  contactId: string;
  displayName: string;
  phoneE164: string | null;
  stageId: string | null;
  stageName: string | null;
  stageKind: CrmStageKind | null;
  /** Etapas a las que se puede mover el contacto desde su etapa actual (calculado en el servidor). */
  allowedStageIds: string[];
}

export interface ContactSearchResult {
  hits: ContactHit[];
  stages: CrmStageOption[];
}
