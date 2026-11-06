import { describe, expect, it } from "vitest";
import { GOLDEN_CASES, type Persona } from "./dataset";
import { runGoldenCase } from "./runner";
import { EVAL_THRESHOLD, EVAL_SCOPE } from "./thresholds";

describe("evals: conversaciones doradas por persona", () => {
  it("el conjunto tiene al menos dos casos por persona y exactamente tres personas", () => {
    const counts = new Map<Persona, number>();
    for (const c of GOLDEN_CASES) counts.set(c.persona, (counts.get(c.persona) ?? 0) + 1);
    expect([...counts.keys()].sort()).toEqual(["captacion-fundacion", "postventa-carpinteria", "ventas-carpinteria"]);
    for (const n of counts.values()) expect(n).toBeGreaterThanOrEqual(EVAL_THRESHOLD.minCasesPerPersona);
  });

  it("las identificaciones de caso son únicas", () => {
    const ids = GOLDEN_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it(`alcanza el umbral (${EVAL_SCOPE}: passRate >= ${EVAL_THRESHOLD.minPassRate})`, async () => {
    const reports = [];
    for (const c of GOLDEN_CASES) reports.push(await runGoldenCase(c));
    const passed = reports.filter((r) => r.pass).length;
    const rate = passed / reports.length;
    const failing = reports.filter((r) => !r.pass);
    expect(failing, JSON.stringify(failing, null, 2)).toEqual([]);
    expect(rate).toBeGreaterThanOrEqual(EVAL_THRESHOLD.minPassRate);
  });
});
