import { describe, expect, it } from "vitest";
import { SimulatedLLM } from "../src/llm";
import { AnalyzerOutput, GeneratorOutput, JudgeOutput } from "@agency/contracts";

describe("mock: LLM scenarios", () => {
  it("scenario default: analyzer clasifica greeting", async () => {
    const llm = new SimulatedLLM({ scenario: "default" });
    const res = await llm.generateStructured({
      role: "analyzer",
      schema: AnalyzerOutput,
      messages: [{ role: "user", content: "Hola, ¿cómo estás?" }],
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.intent).toBe("greeting");
      expect(res.value.sentiment).toBe("positive");
    }
  });

  it("scenario cliente-enojado: analyzer requiere humano", async () => {
    const llm = new SimulatedLLM({ scenario: "cliente-enojado" });
    const res = await llm.generateStructured({
      role: "analyzer",
      schema: AnalyzerOutput,
      messages: [{ role: "user", content: "Estoy muy enojado con el servicio" }],
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.requiresHuman).toBe(true);
      expect(res.value.sentiment).toBe("hostile");
    }
  });

  it("scenario default: generator genera respuesta de precio", async () => {
    const llm = new SimulatedLLM({ scenario: "default" });
    const res = await llm.generateStructured({
      role: "generator",
      schema: GeneratorOutput,
      messages: [{ role: "user", content: "¿Cuánto cuesta la mesa?" }],
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.replyText).toContain("200 EUR");
    }
  });

  it("validator: aprueba tono ok", async () => {
    const llm = new SimulatedLLM({ scenario: "default" });
    const res = await llm.generateStructured({
      role: "validator",
      schema: JudgeOutput,
      messages: [{ role: "user", content: "respuesta correcta" }],
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.verdict).toBe("approve");
    }
  });

  it("error mode: devuelve error", async () => {
    const llm = new SimulatedLLM({ error: true });
    const res = await llm.generateStructured({
      role: "analyzer",
      schema: AnalyzerOutput,
      messages: [{ role: "user", content: "hola" }],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("LLM_ERROR");
  });

  it("slow mode: respeta slowMs", async () => {
    const llm = new SimulatedLLM({ slowMs: 50 });
    const start = Date.now();
    await llm.generateStructured({
      role: "analyzer",
      schema: AnalyzerOutput,
      messages: [{ role: "user", content: "hola" }],
    });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(40);
  });
});
