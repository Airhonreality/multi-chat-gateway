import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // PGlite arranca en frío (WASM) y las migraciones completas tardan varios segundos bajo carga.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
