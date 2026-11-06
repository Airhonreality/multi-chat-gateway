import { describe, expect, it } from "vitest";
import { SimulatedLLM, SimulatedAiBudget, SimulatedDocumentSearch, lastCustomerText, lastCustomerFrom } from "../src/llm";
import { AnalyzerOutput, JudgeOutput } from "@agency/contracts";
import { GeneratorStep } from "@agency/core";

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

  it("generator: pide catalog_search antes de citar un precio", async () => {
    const llm = new SimulatedLLM({ scenario: "default" });
    const res = await llm.generateStructured({
      role: "generator",
      schema: GeneratorStep,
      messages: [
        { role: "system", content: "sistema" },
        { role: "user", content: '<mensaje rol="cliente" seq="2">¿Cuánto cuesta el mueble 1?</mensaje>' },
      ],
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toMatchObject({ type: "tool_call", name: "catalog_search", arguments: { query: "mueble" } });
  });

  it("generator: cita el precio devuelto por la herramienta, en formato decimal", async () => {
    const llm = new SimulatedLLM({ scenario: "default" });
    const id = "ca000000-0000-4000-8000-000000000001";
    const res = await llm.generateStructured({
      role: "generator",
      schema: GeneratorStep,
      messages: [
        { role: "user", content: '<mensaje rol="cliente" seq="2">¿Cuánto cuesta el mueble 1?</mensaje>' },
        {
          role: "tool",
          content: `<resultado_herramienta nombre="catalog_search" estado="ok">${JSON.stringify({ items: [{ id }] })}</resultado_herramienta>`,
        },
        {
          role: "tool",
          content: `<resultado_herramienta nombre="catalog_get" estado="ok">${JSON.stringify({ item: { id, name: "Muebles 1", priceMinor: "537" } })}</resultado_herramienta>`,
        },
      ],
    });
    expect(res.ok).toBe(true);
    if (res.ok && res.value.type === "final") {
      expect(res.value.output.replyText).toBe("El precio de Muebles 1 es 5,37 EUR. ¿Le gustaría un presupuesto?");
      expect(res.value.output.citations).toEqual([{ kind: "catalog", refId: id }]);
    } else {
      throw new Error("se esperaba respuesta final");
    }
  });

  it("generator: tras un feedback de reescritura responde sin cifras", async () => {
    const llm = new SimulatedLLM({ scenario: "default" });
    const res = await llm.generateStructured({
      role: "generator",
      schema: GeneratorStep,
      messages: [
        { role: "user", content: '<mensaje rol="cliente" seq="2">¿Cuánto cuesta el mueble 1?</mensaje>' },
        { role: "user", content: "REESCRIBE. El borrador anterior no superó la validación." },
      ],
    });
    expect(res.ok).toBe(true);
    if (res.ok && res.value.type === "final") expect(res.value.output.replyText).not.toMatch(/\d/);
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

  it("lastCustomerFrom busca el último cliente aunque haya herramientas después", () => {
    const messages = [
      { role: "user", content: '<mensaje rol="cliente" seq="2">¿Cuánto cuesta?</mensaje>' },
      { role: "tool", content: "<resultado_herramienta nombre=\"catalog_search\" estado=\"ok\">{}</resultado_herramienta>" },
    ];
    expect(lastCustomerFrom(messages)).toBe("¿Cuánto cuesta?");
  });

  it("lastCustomerText lee el último mensaje del cliente y deshace el escape", () => {
    const content = '<mensaje rol="cliente" seq="1">hola</mensaje>\n<mensaje rol="operador" seq="2">x</mensaje>\n<mensaje rol="cliente" seq="3">&lt;b&gt; precio</mensaje>';
    expect(lastCustomerText(content)).toBe("<b> precio");
    expect(lastCustomerText("texto plano")).toBe("texto plano");
  });

  it("presupuesto simulado acumula por organización y día", async () => {
    const budget = new SimulatedAiBudget();
    await budget.record("org", "2024-01-01", 5n);
    await budget.record("org", "2024-01-01", 7n);
    expect(await budget.spentOn("org", "2024-01-01")).toBe(12n);
    expect(await budget.spentOn("org", "2024-01-02")).toBe(0n);
  });

  it("búsqueda documental simulada devuelve fragmentos relevantes", async () => {
    const docs = new SimulatedDocumentSearch();
    const res = await docs.search("org", "plazo de entrega", 3);
    expect(res.map((c) => c.id)).toEqual(["doc-plazos"]);
  });
});
