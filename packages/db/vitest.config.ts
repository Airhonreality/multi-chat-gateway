import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // PGlite arranca en frío (WASM) y las migraciones completas tardan varios segundos bajo carga.
    // Con la carga de la máquina (load average > 15) las migraciones de cada prueba superan 30 s.
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});
