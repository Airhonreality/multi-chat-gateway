import { describe, expect, it } from "vitest";
import type { ProviderModel } from "@agency/llm-provider";
import { filterModels, formatContext, formatUsdPerMillion } from "./models-filter";

const MODELS: ProviderModel[] = [
  { id: "vendor/alpha", name: "Alpha Grande", contextLength: 128000, inputUsdPerMTok: 1, outputUsdPerMTok: 4, supportsTools: true },
  { id: "vendor/beta", name: "Beta", contextLength: null, inputUsdPerMTok: null, outputUsdPerMTok: null, supportsTools: false },
];

describe("filterModels", () => {
  it("sin criterio devuelve todos", () => {
    expect(filterModels(MODELS, { query: "", onlyWithTools: false })).toHaveLength(2);
  });

  it("busca por id o nombre sin distinguir mayúsculas", () => {
    expect(filterModels(MODELS, { query: "BETA", onlyWithTools: false }).map((m) => m.id)).toEqual(["vendor/beta"]);
    expect(filterModels(MODELS, { query: "grande", onlyWithTools: false }).map((m) => m.id)).toEqual(["vendor/alpha"]);
  });

  it("el filtro de herramientas deja solo los que las soportan", () => {
    expect(filterModels(MODELS, { query: "", onlyWithTools: true }).map((m) => m.id)).toEqual(["vendor/alpha"]);
  });

  it("combina búsqueda y filtro", () => {
    expect(filterModels(MODELS, { query: "beta", onlyWithTools: true })).toEqual([]);
  });
});

describe("formato de contexto y precio", () => {
  it("contexto sin dato muestra guion; con dato, tokens", () => {
    expect(formatContext(null)).toBe("—");
    expect(formatContext(128000)).toContain("128");
  });

  it("precio sin dato dice que no está informado", () => {
    expect(formatUsdPerMillion(null)).toBe("No informado");
    expect(formatUsdPerMillion(1.5)).toContain("1,5");
  });
});
