import { describe, expect, it } from "vitest";
import { budgetState, estimateCostMicroUsd, estimateTokens, runAiPipeline, utcDay } from "../src";
import { PRICING, ScriptedLLM, baseConfig, buildWorld, CONV_ID } from "./ai/fakes";
import { ORG, T0 } from "./fakes";

describe("presupuesto diario: estado", () => {
  it.each([
    [0n, 100n, "ok"],
    [79n, 100n, "ok"],
    [80n, 100n, "alert"],
    [99n, 100n, "alert"],
    [100n, 100n, "exhausted"],
    [150n, 100n, "exhausted"],
    [0n, 0n, "exhausted"],
  ])("gastado %s de %s → %s", (spent, limit, expected) => {
    expect(budgetState(spent, limit)).toBe(expected);
  });

  it("calcula el coste estimado en micro-USD a partir de tokens", () => {
    const text = "a".repeat(4000); // 1000 tokens
    expect(estimateTokens(text)).toBe(1000);
    expect(estimateCostMicroUsd(PRICING.generator, text, "")).toBe(3000n);
    expect(estimateCostMicroUsd(PRICING.generator, "", "a".repeat(400))).toBe(1500n);
  });

  it("usa el día UTC como clave", () => {
    expect(utcDay(new Date("2024-06-01T23:30:00-02:00"))).toBe("2024-06-02");
  });
});

const greeting = (role: string) =>
  role === "analyzer"
    ? { intent: "greeting", sentiment: "positive", urgency: "normal", language: "es", entities: { productMentions: [], quantities: [], dates: [] }, requiresCatalog: false, requiresHuman: false, reasons: [] }
    : { replyText: "Hola, ¿en qué puedo ayudarle?", citations: [], actions: [], confidence: 0.9 };

describe("presupuesto: corte a draft_only en el pipeline", () => {
  it("con presupuesto agotado la respuesta queda como borrador y nunca se envía", async () => {
    const llm = new ScriptedLLM((role) => (role === "generator" ? { type: "final", output: greeting(role) } : greeting(role)));
    const world = buildWorld({ llm });
    await world.ports.budget.record(ORG, utcDay(T0), 500n);

    const outcome = await runAiPipeline(
      { organizationId: ORG, conversationId: CONV_ID },
      world.ports,
      baseConfig({ dailyLimitMicroUsd: 500n }),
    );

    expect(outcome).toMatchObject({ status: "draft", reason: "budget_exhausted" });
    expect(world.outbox.items.size).toBe(0);
    expect(world.drafts.items.size).toBe(1);
  });

  it("el coste de cada llamada se registra en el contador diario", async () => {
    const llm = new ScriptedLLM((role) => (role === "generator" ? { type: "final", output: greeting(role) } : greeting(role)));
    const world = buildWorld({ llm });

    const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV_ID }, world.ports, baseConfig());

    expect(outcome.status).toBe("sent");
    expect(await world.ports.budget.spentOn(ORG, utcDay(T0))).toBeGreaterThan(0n);
  });

  it("el corte ocurre en la ejecución que supera el límite, y la siguiente ya es borrador", async () => {
    const llm = new ScriptedLLM((role) => (role === "generator" ? { type: "final", output: greeting(role) } : greeting(role)));
    const world = buildWorld({ llm });
    const config = baseConfig({ dailyLimitMicroUsd: 1_000_000n });

    const first = await runAiPipeline({ organizationId: ORG, conversationId: CONV_ID }, world.ports, config);
    expect(first.status).toBe("sent");
    const spent = await world.ports.budget.spentOn(ORG, utcDay(T0));
    expect(spent).toBeGreaterThan(0n);

    // Ajusta el límite justo al consumo acumulado: la siguiente ejecución ya no envía.
    const second = await runAiPipeline(
      { organizationId: ORG, conversationId: CONV_ID },
      world.ports,
      baseConfig({ dailyLimitMicroUsd: spent }),
    );
    expect(second).toMatchObject({ status: "draft", reason: "budget_exhausted" });
    expect(world.outbox.items.size).toBe(1);
  });
});
