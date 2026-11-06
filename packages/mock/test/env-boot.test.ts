import { describe, expect, it } from "vitest";
import { loadEnv } from "@agency/core";

const base = {
  CHANNEL_MODE: "simulated",
  APP_URL: "http://localhost:3000",
};

describe("arranque: DATA_MODE=mock y NODE_ENV=production", () => {
  it("se rechaza en producción", () => {
    expect(() =>
      loadEnv({ ...base, NODE_ENV: "production", DATA_MODE: "mock" }),
    ).toThrow(/DATA_MODE=mock no está permitido en NODE_ENV=production/);
  });

  it("se acepta en desarrollo y en test sin Docker ni variables de nivel 1", () => {
    for (const NODE_ENV of ["development", "test"] as const) {
      const env = loadEnv({ ...base, NODE_ENV, DATA_MODE: "mock" });
      expect(env.mode).toBe("mock");
      expect(env.required).toEqual([]);
    }
  });
});
