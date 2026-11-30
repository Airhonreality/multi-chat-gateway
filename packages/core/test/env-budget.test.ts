import { describe, expect, it } from "vitest";
import { loadEnv, usdToMicro } from "../src/env";

/* AI_BUDGET_USD_DAILY: valor por defecto del presupuesto de IA (docs/06, 2.3). Opcional; si está, debe ser válido. */

const base = { NODE_ENV: "development", DATA_MODE: "mock", CHANNEL_MODE: "simulated", APP_URL: "http://localhost:3000" };

describe("usdToMicro", () => {
  it("convierte importes exactos a micro-USD sin coma flotante", () => {
    expect(usdToMicro("5")).toBe(BigInt(5_000_000));
    expect(usdToMicro("0.5")).toBe(BigInt(500_000));
    expect(usdToMicro("12.345678")).toBe(BigInt(12_345_678));
    expect(usdToMicro("0.000001")).toBe(BigInt(1));
  });

  it("rechaza formatos que no son importes", () => {
    expect(usdToMicro(undefined)).toBeNull();
    expect(usdToMicro("")).toBeNull();
    expect(usdToMicro("-1")).toBeNull();
    expect(usdToMicro("1,5")).toBeNull();
    expect(usdToMicro("1.0000001")).toBeNull();
    expect(usdToMicro("cinco")).toBeNull();
  });
});

describe("AI_BUDGET_USD_DAILY en loadEnv", () => {
  it("es opcional: sin valor o vacía, el arranque no falla", () => {
    expect(() => loadEnv(base)).not.toThrow();
    expect(() => loadEnv({ ...base, AI_BUDGET_USD_DAILY: "" })).not.toThrow();
  });

  it("acepta un importe positivo", () => {
    expect(loadEnv({ ...base, AI_BUDGET_USD_DAILY: "5" }).data.AI_BUDGET_USD_DAILY).toBe("5");
  });

  it("un valor mal formado o cero hace fallar el arranque y nombra la variable", () => {
    expect(() => loadEnv({ ...base, AI_BUDGET_USD_DAILY: "mucho" })).toThrow(/AI_BUDGET_USD_DAILY/);
    expect(() => loadEnv({ ...base, AI_BUDGET_USD_DAILY: "0" })).toThrow(/AI_BUDGET_USD_DAILY/);
  });
});
