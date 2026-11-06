import { expect, test } from "@playwright/test";
import { simulateInboundEnabled } from "../../src/app/api/realtime/simulate-inbound/gate";

/* E12 · cierre (a) de E6: POST /api/realtime/simulate-inbound solo existe con DATA_MODE=mock y
   NODE_ENV distinto de production. La ruta llama a simulateInboundEnabled antes de tocar el
   runtime; esta prueba cubre la matriz completa. El comportamiento HTTP en modo mock lo cubre
   realtime.spec.ts (200). El 404 en live/production no se puede levantar aquí sin un servidor
   live completo; ver docs/decisions/e12-endurecimiento.md. */

test.describe("E12 · puerta de simulate-inbound", () => {
  const cases: Array<[string, { DATA_MODE?: string; NODE_ENV?: string }, boolean]> = [
    ["mock en development", { DATA_MODE: "mock", NODE_ENV: "development" }, true],
    ["mock en test", { DATA_MODE: "mock", NODE_ENV: "test" }, true],
    ["mock en production (404)", { DATA_MODE: "mock", NODE_ENV: "production" }, false],
    ["live en development (404)", { DATA_MODE: "live", NODE_ENV: "development" }, false],
    ["live en production (404)", { DATA_MODE: "live", NODE_ENV: "production" }, false],
    ["DATA_MODE ausente (404)", { NODE_ENV: "development" }, false],
    ["DATA_MODE vacío (404)", { DATA_MODE: "", NODE_ENV: "development" }, false],
    ["NODE_ENV ausente en mock (se permite: no es production)", { DATA_MODE: "mock" }, true],
  ];

  for (const [name, env, expected] of cases) {
    test(`${name} -> ${expected ? "habilitada" : "404"}`, () => {
      expect(simulateInboundEnabled(env)).toBe(expected);
    });
  }
});
