import type { Contact, PipelineStage } from "../src";

/**
 * Datos de volumen para la prueba de latencia de búsqueda global (E11): N contactos con nombres,
 * teléfonos, etiquetas y etapas variados. Determinista: mismo N, mismos datos.
 */
const FIRST = ["Ana", "Luis", "Marta", "Pablo", "Lucía", "Javier", "Elena", "Óscar", "Carmen", "Raúl"];
const LAST = ["García", "Martínez", "López", "Sánchez", "Pérez", "Gómez", "Díez", "Núñez", "Vega", "Solís"];

export const VOLUME_QUERIES = [
  "ana",
  "garcía",
  "contacto 4321",
  "611",
  "urgente",
  "presupuesto",
  "óscar",
  "zzqx",
] as const;

export function buildVolumeContacts(
  organizationId: string,
  stages: PipelineStage[],
  count: number,
): Contact[] {
  const now = new Date("2026-01-01T09:00:00Z");
  const out: Contact[] = [];
  for (let i = 0; i < count; i++) {
    const stage = stages[i % (stages.length + 1)];
    const tags = i % 10 === 0 ? ["urgente"] : i % 7 === 0 ? ["fabricante"] : [];
    out.push({
      id: uuidFor(i),
      organizationId,
      displayName: `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]} ${i}`,
      phoneE164: `+34${String(600000000 + i).padStart(9, "0")}`,
      email: null,
      tags,
      stageId: stage?.id ?? null,
      projectId: null,
      segment: (["lead", "in_progress", "after_sale", "supplier", "other"] as const)[i % 5]!,
      notesPinned: null,
      ownerMembershipId: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  return out;
}

/** UUID determinista para el índice i (válido para columnas uuid). */
export function uuidFor(i: number): string {
  return `c1000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
}

/** Percentil sobre tiempos en milisegundos (método: nearest-rank). */
export function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.max(0, rank - 1)] ?? 0;
}
