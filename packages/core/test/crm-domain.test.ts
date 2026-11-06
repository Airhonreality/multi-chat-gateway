import { describe, expect, it } from "vitest";
import {
  PIPELINE_STAGE_KINDS,
  allowedStageTargets,
  canTransitionStage,
  compareSearchHits,
  matchesSegmentFilter,
  normalizeTag,
  scoreContactMatch,
  segmentForStageKind,
  type PipelineStageKind,
} from "../src/domain";

/** Matriz completa de transiciones permitidas, de la máquina de domain.ts. */
const ALLOWED: Record<PipelineStageKind | "none", PipelineStageKind[]> = {
  none: ["lead"],
  lead: ["quote", "closed_lost"],
  quote: ["lead", "in_production", "closed_lost"],
  in_production: ["quote", "delivered", "closed_lost"],
  delivered: ["in_production", "closed_won"],
  closed_won: [],
  closed_lost: ["lead"],
};

describe("E11: máquina de transiciones del pipeline", () => {
  const origins: Array<PipelineStageKind | null> = [null, ...PIPELINE_STAGE_KINDS];
  for (const from of origins) {
    for (const to of PIPELINE_STAGE_KINDS) {
      const expected = ALLOWED[from ?? "none"].includes(to);
      it(`${from ?? "sin etapa"} -> ${to}: ${expected ? "válida" : "inválida"}`, () => {
        expect(canTransitionStage(from, to)).toBe(expected);
      });
    }
  }

  it("allowedStageTargets devuelve exactamente los destinos válidos", () => {
    for (const from of origins) {
      expect([...allowedStageTargets(from)]).toEqual(ALLOWED[from ?? "none"]);
    }
  });

  it("closed_won es terminal y ninguna etapa vuelve a sin etapa", () => {
    expect(allowedStageTargets("closed_won")).toEqual([]);
    for (const from of origins) expect(canTransitionStage(from, "closed_won") && from !== "delivered").toBe(false);
  });

  it("el segmento de bandeja sigue a la etapa, salvo proveedor", () => {
    expect(segmentForStageKind("lead", "other")).toBe("lead");
    expect(segmentForStageKind("quote", "lead")).toBe("in_progress");
    expect(segmentForStageKind("in_production", "lead")).toBe("in_progress");
    expect(segmentForStageKind("delivered", "in_progress")).toBe("after_sale");
    expect(segmentForStageKind("closed_won", "in_progress")).toBe("after_sale");
    expect(segmentForStageKind("closed_lost", "lead")).toBe("other");
    expect(segmentForStageKind("quote", "supplier")).toBe("supplier");
  });
});

describe("E11: filtros de segmento y búsqueda", () => {
  const subject = {
    stageKind: "quote" as const,
    tags: ["urgente", "cocina"],
    segment: "in_progress" as const,
    ownerMembershipId: "m1",
  };

  it("un filtro vacío coincide con todo, incluidos los contactos sin etapa", () => {
    expect(matchesSegmentFilter({}, { ...subject, stageKind: null })).toBe(true);
    expect(matchesSegmentFilter({ stageKinds: [] }, { ...subject, stageKind: null })).toBe(true);
  });

  it("cada criterio presente debe cumplirse", () => {
    expect(matchesSegmentFilter({ stageKinds: ["quote"] }, subject)).toBe(true);
    expect(matchesSegmentFilter({ stageKinds: ["lead"] }, subject)).toBe(false);
    expect(matchesSegmentFilter({ tagsAll: ["urgente", "cocina"] }, subject)).toBe(true);
    expect(matchesSegmentFilter({ tagsAll: ["urgente", "otra"] }, subject)).toBe(false);
    expect(matchesSegmentFilter({ segments: ["lead"] }, subject)).toBe(false);
    expect(matchesSegmentFilter({ ownerMembershipId: "m2" }, subject)).toBe(false);
    expect(matchesSegmentFilter({ stageKinds: ["quote"], ownerMembershipId: "m1" }, subject)).toBe(true);
  });

  it("puntúa nombre exacto (3), prefijo (2), otras coincidencias (1) y ninguna (0)", () => {
    const base = { phoneE164: "+34600111222", tags: [] as string[], stageName: "Presupuesto" };
    expect(scoreContactMatch("ana", { ...base, displayName: "Ana" })).toBe(3);
    expect(scoreContactMatch("ana", { ...base, displayName: "Ana Ruiz" })).toBe(2);
    expect(scoreContactMatch("ana", { ...base, displayName: "Juana" })).toBe(1);
    expect(scoreContactMatch("600111", { ...base, displayName: "Sin nombre" })).toBe(1);
    expect(scoreContactMatch("60", { ...base, displayName: "Sin nombre" })).toBe(0);
    expect(scoreContactMatch("presu", { ...base, displayName: "Sin nombre" })).toBe(1);
    expect(scoreContactMatch("zz", { ...base, displayName: "Ana" })).toBe(0);
    expect(scoreContactMatch("", { ...base, displayName: "Ana" })).toBe(0);
  });

  it("ordena por puntuación, luego nombre y luego id", () => {
    const hits = [
      { score: 1, displayName: "B", contactId: "2" },
      { score: 3, displayName: "Z", contactId: "9" },
      { score: 1, displayName: "A", contactId: "1" },
      { score: 1, displayName: "A", contactId: "0" },
    ];
    expect(hits.sort(compareSearchHits).map((h) => `${h.score}${h.displayName}${h.contactId}`)).toEqual([
      "3Z9",
      "1A0",
      "1A1",
      "1B2",
    ]);
  });

  it("normaliza etiquetas: recorta, pasa a minúsculas y colapsa espacios", () => {
    expect(normalizeTag("  Cocina   Roble ")).toBe("cocina roble");
  });
});
