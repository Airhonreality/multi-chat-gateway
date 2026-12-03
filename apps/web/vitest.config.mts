import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** Pruebas unitarias de la lógica pura de apps/web (src/**). Las E2E son de Playwright (tests/e2e). */
export default defineConfig({
  resolve: {
    alias: [{ find: /^@\//, replacement: `${fileURLToPath(new URL("./src", import.meta.url))}/` }],
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
